package unlock

import (
	"testing"
)

func TestParseHelpers(t *testing.T) {
	loc := parseCFTraceLoc("fl=123\nh=chatgpt.com\nloc=US\ntls=TLSv1.3\n")
	if loc != "US" {
		t.Fatalf("expected loc=US, got %q", loc)
	}
	if m := tiktokRegionRe.FindStringSubmatch(`{"region":"JP"}`); len(m) != 2 || m[1] != "JP" {
		t.Fatalf("expected JP region match, got %v", m)
	}
	if m := ytCountryRe.FindStringSubmatch(`{"countryCode":"SG"}`); len(m) != 2 || m[1] != "SG" {
		t.Fatalf("expected SG countryCode match, got %v", m)
	}
}
