package kernel

import (
	"encoding/json"
	"strings"
	"testing"
)

func renderJSON(t *testing.T, kernelType string, inbounds []Inbound) map[string]interface{} {
	t.Helper()
	r, err := Render(kernelType, inbounds)
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]interface{}
	if err := json.Unmarshal([]byte(r.Files[0].Content), &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func outboundByTag(cfg map[string]interface{}, tag string) map[string]interface{} {
	for _, o := range cfg["outbounds"].([]interface{}) {
		if m := o.(map[string]interface{}); m["tag"] == tag {
			return m
		}
	}
	return nil
}

func ruleOutbounds(rules []interface{}, key string) []string {
	var out []string
	for _, r := range rules {
		m := r.(map[string]interface{})
		if v, ok := m[key].(string); ok {
			out = append(out, v)
		} else if a, ok := m["action"].(string); ok {
			out = append(out, a)
		}
	}
	return out
}

var chainUser = []User{{ID: 7, UUID: "11111111-1111-4111-8111-111111111111", Password: "userpw"}}

func TestChainSingboxImportedProxy(t *testing.T) {
	via := Endpoint{Host: "1.2.3.4", Port: 443, Direct: true, Proxy: Proxy{
		"type": "trojan", "server": "1.2.3.4", "port": 443, "password": "tpw", "sni": "t.example.com"}}
	in := Inbound{ID: 1, Protocol: ProtocolVLESS, Port: 443, Settings: Settings{UUID: "00000000-0000-4000-8000-000000000000"},
		Security: Security{Type: SecurityNone}, Users: chainUser, Via: &via}
	plain := Inbound{ID: 2, Protocol: ProtocolTrojan, Port: 444, Settings: Settings{Password: "p"},
		Security: Security{Type: SecurityTLS, SNI: "a.example.com", CertPEM: "c", KeyPEM: "k"}, Users: chainUser}
	cfg := renderJSON(t, TypeSingbox, []Inbound{in, plain})

	ob := outboundByTag(cfg, "via-1")
	if ob == nil || ob["type"] != "trojan" || ob["server"] != "1.2.3.4" || ob["password"] != "tpw" || ob["routing_mark"] != nil {
		t.Fatalf("chain outbound: %v", ob)
	}
	if ob := outboundByTag(cfg, "via-1-u7"); ob == nil || ob["routing_mark"] != float64(UserMark(7)) {
		t.Fatalf("user chain outbound must carry the user's mark: %v", ob)
	}
	route := cfg["route"].(map[string]interface{})
	got := strings.Join(ruleOutbounds(route["rules"].([]interface{}), "outbound"), ",")
	if got != "via-1-u7,via-1,flyx-u7" || route["final"] != "direct" {
		t.Fatalf("rule order: %s", got)
	}
}

func TestChainXraySelfBuiltTargets(t *testing.T) {
	cert, key, err := SelfSignedCert("b.example.com")
	if err != nil {
		t.Fatal(err)
	}
	trojan := Inbound{ID: 9, Protocol: ProtocolTrojan, Port: 8443, Settings: Settings{Password: "tpw"},
		Transport: Transport{Type: TransportWS, Path: "/ws"},
		Security:  Security{Type: SecurityTLS, SNI: "b.example.com", CertMode: CertModeSelf, CertPEM: cert, KeyPEM: key, Fingerprint: "chrome"}}
	reality := Inbound{ID: 10, Protocol: ProtocolVLESS, Port: 443,
		Settings:  Settings{UUID: "22222222-2222-4222-8222-222222222222", Flow: FlowVision},
		Transport: Transport{Type: TransportTCP},
		Security: Security{Type: SecurityReality, SNI: "www.example.com", RealityPublicKey: "pub",
			RealityShortIDs: []string{"ab"}, Fingerprint: "chrome"}}

	a := Inbound{ID: 1, Protocol: ProtocolVLESS, Port: 1000, Settings: Settings{UUID: "00000000-0000-4000-8000-000000000000"},
		Security: Security{Type: SecurityNone}, Users: chainUser,
		Via: &Endpoint{Host: "5.6.7.8", Port: 8443, Direct: true, Inbound: trojan}}
	b := Inbound{ID: 2, Protocol: ProtocolShadowsocks, Port: 1001,
		Settings: Settings{Method: "aes-128-gcm", Password: "x"},
		Via:      &Endpoint{Host: "9.9.9.9", Port: 443, Direct: true, Inbound: reality}}
	cfg := renderJSON(t, TypeXray, []Inbound{a, b})

	ob := outboundByTag(cfg, "via-1")
	stream := ob["streamSettings"].(map[string]interface{})
	tls := stream["tlsSettings"].(map[string]interface{})
	pin, _ := certSHA256(cert)
	if ob["protocol"] != "trojan" || stream["network"] != "ws" || tls["pinnedPeerCertSha256"] != pin || tls["allowInsecure"] != nil {
		t.Fatalf("self-signed target must be pinned: %v", ob)
	}
	userOb := outboundByTag(cfg, "via-1-u7")
	if mark := userOb["streamSettings"].(map[string]interface{})["sockopt"].(map[string]interface{})["mark"]; mark != float64(UserMark(7)) {
		t.Fatalf("user chain outbound mark: %v", userOb)
	}
	r := outboundByTag(cfg, "via-2")
	settings := r["settings"].(map[string]interface{})
	rs := r["streamSettings"].(map[string]interface{})["realitySettings"].(map[string]interface{})
	if settings["flow"] != FlowVision || settings["encryption"] != "none" || settings["address"] != "9.9.9.9" || settings["vnext"] != nil || rs["publicKey"] != "pub" || rs["shortId"] != "ab" {
		t.Fatalf("reality target: %v", r)
	}
	rules := cfg["routing"].(map[string]interface{})["rules"].([]interface{})
	if got := strings.Join(ruleOutbounds(rules, "outboundTag"), ","); got != "via-1-u7,via-1,via-2,flyx-u7" {
		t.Fatalf("rule order: %s", got)
	}
}

func TestChainBlockedWhenTargetGone(t *testing.T) {
	in := Inbound{ID: 3, Protocol: ProtocolShadowsocks, Port: 1000, Settings: Settings{Method: "aes-128-gcm", Password: "x"},
		Security: Security{Type: SecurityShadowTLS, SNI: "www.example.com", ShadowTLSPassword: "stlspassword"},
		Via:      &Endpoint{}}
	cfg := renderJSON(t, TypeSingbox, []Inbound{in})
	rule := cfg["route"].(map[string]interface{})["rules"].([]interface{})[0].(map[string]interface{})
	if rule["action"] != "reject" || len(rule["inbound"].([]interface{})) != 2 {
		t.Fatalf("sing-box must reject both the ShadowTLS front and its backend: %v", rule)
	}

	in.Security = Security{Type: SecurityNone}
	cfg = renderJSON(t, TypeXray, []Inbound{in})
	rule = cfg["routing"].(map[string]interface{})["rules"].([]interface{})[0].(map[string]interface{})
	if rule["outboundTag"] != "block" {
		t.Fatalf("xray must block: %v", rule)
	}
}

func TestCheckChainRejections(t *testing.T) {
	hy2 := Endpoint{Host: "1.1.1.1", Port: 443, Inbound: Inbound{Protocol: ProtocolHysteria2, Settings: Settings{Password: "p"},
		Security: Security{Type: SecurityTLS, SNI: "h.example.com"}}}
	if err := CheckChain(TypeXray, hy2); err == nil {
		t.Fatal("xray cannot dial hysteria2")
	}
	if err := CheckChain(TypeSingbox, hy2); err != nil {
		t.Fatalf("sing-box dials hysteria2: %v", err)
	}
	snell := Endpoint{Host: "1.1.1.1", Port: 443, Inbound: Inbound{Protocol: ProtocolSnell, Settings: Settings{Password: "p"}}}
	if err := CheckChain(TypeSingbox, snell); err == nil {
		t.Fatal("sing-box cannot dial snell")
	}
	if err := CheckChain(TypeSnell, hy2); err == nil {
		t.Fatal("snell kernel has no outbounds")
	}
	insecure := Endpoint{Host: "1.1.1.1", Port: 443, Proxy: Proxy{"type": "trojan", "server": "1.1.1.1", "port": 443,
		"password": "p", "skip-cert-verify": true}}
	if err := CheckChain(TypeXray, insecure); err == nil {
		t.Fatal("xray cannot skip certificate verification")
	}
	insecure.Proxy["fingerprint"] = strings.Repeat("ab", 32)
	if err := CheckChain(TypeXray, insecure); err != nil {
		t.Fatalf("a pinned certificate works: %v", err)
	}
	if _, err := Render(TypeSnell, []Inbound{{ID: 1, Protocol: ProtocolSnell, Port: 1, Via: &hy2}}); err == nil {
		t.Fatal("snell render must refuse a chained inbound")
	}
}

func TestXrayChainOutboundFlatSettingsAllProtocols(t *testing.T) {
	cases := []struct {
		name  string
		ep    Endpoint
		check func(t *testing.T, s obj)
	}{
		{
			name: "shadowsocks",
			ep: Endpoint{Host: "47.178.15.55", Port: 15167, Proxy: Proxy{
				"type": "ss", "server": "47.178.15.55", "port": 15167,
				"cipher": "aes-256-gcm", "password": "secret",
			}},
			check: func(t *testing.T, s obj) {
				if s["address"] != "47.178.15.55" || s["port"] != 15167 || s["method"] != "aes-256-gcm" || s["password"] != "secret" {
					t.Fatalf("unexpected ss flat settings: %v", s)
				}
			},
		},
		{
			name: "socks",
			ep: Endpoint{Host: "1.2.3.4", Port: 1080, Proxy: Proxy{
				"type": "socks5", "server": "1.2.3.4", "port": 1080,
				"username": "u1", "password": "p1",
			}},
			check: func(t *testing.T, s obj) {
				if s["address"] != "1.2.3.4" || s["port"] != 1080 || s["user"] != "u1" || s["pass"] != "p1" {
					t.Fatalf("unexpected socks flat settings: %v", s)
				}
			},
		},
		{
			name: "http",
			ep: Endpoint{Host: "1.2.3.4", Port: 8080, Proxy: Proxy{
				"type": "http", "server": "1.2.3.4", "port": 8080,
				"username": "hu", "password": "hp",
			}},
			check: func(t *testing.T, s obj) {
				if s["address"] != "1.2.3.4" || s["port"] != 8080 || s["user"] != "hu" || s["pass"] != "hp" {
					t.Fatalf("unexpected http flat settings: %v", s)
				}
			},
		},
		{
			name: "trojan",
			ep: Endpoint{Host: "t.example.com", Port: 443, Proxy: Proxy{
				"type": "trojan", "server": "t.example.com", "port": 443,
				"password": "tpw", "sni": "t.example.com",
			}},
			check: func(t *testing.T, s obj) {
				if s["address"] != "t.example.com" || s["port"] != 443 || s["password"] != "tpw" {
					t.Fatalf("unexpected trojan flat settings: %v", s)
				}
			},
		},
		{
			name: "vmess",
			ep: Endpoint{Host: "v.example.com", Port: 443, Proxy: Proxy{
				"type": "vmess", "server": "v.example.com", "port": 443,
				"uuid": "11111111-1111-4111-8111-111111111111", "cipher": "auto",
			}},
			check: func(t *testing.T, s obj) {
				if s["address"] != "v.example.com" || s["port"] != 443 || s["id"] != "11111111-1111-4111-8111-111111111111" || s["security"] != "auto" {
					t.Fatalf("unexpected vmess flat settings: %v", s)
				}
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ob, err := xrayChainOutbound(tc.ep, "via-test")
			if err != nil {
				t.Fatalf("xrayChainOutbound(%s): %v", tc.name, err)
			}
			s := ob["settings"].(obj)
			if s["servers"] != nil || s["vnext"] != nil {
				t.Fatalf("%s must not emit deprecated servers/vnext arrays: %v", tc.name, s)
			}
			tc.check(t, s)

			// Verify legacy Xray (< v26.1) compatibility mode emits servers / vnext arrays
			legacyOb, err := xrayChainOutboundWith(tc.ep, "via-legacy", RenderOptions{XrayLegacyOutbounds: true})
			if err != nil {
				t.Fatalf("xrayChainOutboundWith legacy (%s): %v", tc.name, err)
			}
			ls := legacyOb["settings"].(obj)
			if tc.name == "vmess" {
				if ls["vnext"] == nil {
					t.Fatalf("legacy %s must emit vnext array: %v", tc.name, ls)
				}
			} else if ls["servers"] == nil {
				t.Fatalf("legacy %s must emit servers array: %v", tc.name, ls)
			}
		})
	}
}

func renderJSONString(t *testing.T, content string) map[string]interface{} {
	t.Helper()
	var cfg map[string]interface{}
	if err := json.Unmarshal([]byte(content), &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}
