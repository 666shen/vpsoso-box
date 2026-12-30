package gateway

import "strings"

// NormalizeBuiltinTemplateID maps legacy built-in template IDs to their modern
// equivalents while leaving custom_* IDs untouched.
func NormalizeBuiltinTemplateID(name string) string {
	switch strings.TrimSpace(name) {
	case "", "ai_hub":
		return "ai_hub"
	case "video_stream", "cloud_status":
		return "video_stream"
	case "tech_blog", "minimal":
		return "tech_blog"
	default:
		return strings.TrimSpace(name)
	}
}

// DecoyHTMLForTemplate returns the static HTML for a named built-in decoy template.
func DecoyHTMLForTemplate(name string) string {
	switch NormalizeBuiltinTemplateID(name) {
	case "video_stream":
		return VideoStreamDecoyHTML
	case "tech_blog":
		return TechBlogDecoyHTML
	default:
		return AIHubDecoyHTML
	}
}

// DefaultDecoyHTML aliases AIHubDecoyHTML for backwards compatibility.
const DefaultDecoyHTML = AIHubDecoyHTML

// AIHubDecoyHTML is a high-craft, zero-external-dependency Open-Weights AI
// model hub & checkpoint mirror with live filtering, search, SHA256 inspector
// and CLI pull helper.
const AIHubDecoyHTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>OpenWeights Hub — Edge AI Model Registry &amp; Checkpoint Mirror</title>
<style>
  :root{--bg:#090d16;--panel:#111827;--panel2:#161f32;--border:#1f2a40;--text:#e5ecf6;--muted:#8b9bb4;--accent:#3b82f6;--accent2:#10b981;--warn:#f59e0b}
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;background:radial-gradient(ellipse at top,#131e38 0%,var(--bg) 55%);color:var(--text);min-height:100vh;line-height:1.5}
  header{position:sticky;top:0;z-index:20;backdrop-filter:blur(12px);background:rgba(9,13,22,.82);border-bottom:1px solid var(--border)}
  .nav{max-width:1120px;margin:0 auto;padding:14px 20px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
  .brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:16px;letter-spacing:-.01em}
  .logo{width:30px;height:30px;border-radius:8px;background:linear-gradient(135deg,#3b82f6,#06b6d4);display:grid;place-items:center;font-weight:800;font-size:14px;color:#fff;box-shadow:0 4px 14px rgba(59,130,246,.35)}
  .badge{font-size:11px;padding:3px 8px;border-radius:999px;background:rgba(16,185,129,.12);color:#34d399;border:1px solid rgba(16,185,129,.25);font-weight:500}
  .wrap{max-width:1120px;margin:0 auto;padding:28px 20px 64px}
  .hero{display:grid;grid-template-columns:1.5fr 1fr;gap:18px;margin-bottom:24px}
  @media(max-width:820px){.hero{grid-template-columns:1fr}}
  .hero-card{background:linear-gradient(145deg,rgba(22,31,50,.92),rgba(17,24,39,.95));border:1px solid var(--border);border-radius:16px;padding:24px}
  .hero h1{margin:0 0 8px;font-size:26px;letter-spacing:-.02em;color:#f8fafc}
  .hero p{margin:0 0 18px;color:var(--muted);font-size:14px}
  .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  .stat{background:rgba(9,13,22,.6);border:1px solid var(--border);border-radius:12px;padding:12px}
  .stat b{display:block;font-size:18px;color:#f8fafc;font-variant-numeric:tabular-nums}
  .stat span{font-size:11px;color:var(--muted)}
  .cmd-box{background:#060911;border:1px solid var(--border);border-radius:12px;padding:14px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#93c5fd;overflow-x:auto}
  .cmd-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-family:inherit;font-size:11px;color:var(--muted)}
  .controls{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:18px}
  .search{flex:1;min-width:220px;background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:10px 14px;color:var(--text);font-size:13px;outline:none}
  .search:focus{border-color:var(--accent)}
  .tabs{display:flex;gap:6px;flex-wrap:wrap}
  .tab{background:var(--panel);border:1px solid var(--border);color:var(--muted);padding:8px 14px;border-radius:9px;font-size:12px;font-weight:500;cursor:pointer;transition:.15s}
  .tab.active,.tab:hover{border-color:var(--accent);color:#fff;background:rgba(59,130,246,.14)}
  .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
  @media(max-width:780px){.grid{grid-template-columns:1fr}}
  .card{background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:18px;display:flex;flex-direction:column;gap:12px;transition:.18s}
  .card:hover{border-color:#33486e;transform:translateY(-2px);box-shadow:0 10px 28px rgba(0,0,0,.3)}
  .card-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
  .m-title{font-weight:650;font-size:15px;color:#f8fafc;word-break:break-word}
  .m-org{font-size:12px;color:var(--muted);margin-top:2px}
  .pill{font-size:11px;padding:2px 8px;border-radius:6px;background:rgba(59,130,246,.12);color:#93c5fd;border:1px solid rgba(59,130,246,.22);white-space:nowrap}
  .m-desc{font-size:13px;color:#b2c0d6;margin:0}
  .tags{display:flex;gap:6px;flex-wrap:wrap}
  .tag{font-size:11px;padding:2px 7px;border-radius:5px;background:var(--panel2);color:var(--muted);font-family:ui-monospace,monospace}
  .card-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;padding-top:10px;border-top:1px solid var(--border);flex-wrap:wrap}
  .meta{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
  .actions{display:flex;gap:8px}
  .btn{border:1px solid var(--border);background:var(--panel2);color:var(--text);padding:7px 12px;border-radius:8px;font-size:12px;font-weight:500;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:5px}
  .btn:hover{border-color:#4b638a}
  .btn-primary{background:var(--accent);border-color:var(--accent);color:#fff}
  .btn-primary:hover{background:#2563eb}
  dialog{background:var(--panel);color:var(--text);border:1px solid var(--border);border-radius:16px;padding:0;max-width:560px;width:92%;box-shadow:0 24px 60px rgba(0,0,0,.6)}
  dialog::backdrop{background:rgba(3,6,14,.72);backdrop-filter:blur(4px)}
  .dlg-h{padding:16px 20px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center}
  .dlg-b{padding:18px 20px;display:flex;flex-direction:column;gap:12px;font-size:13px}
  .code{background:#060911;border:1px solid var(--border);border-radius:10px;padding:12px;font-family:ui-monospace,monospace;font-size:12px;color:#bfdbfe;word-break:break-all}
  footer{margin-top:42px;padding-top:20px;border-top:1px solid var(--border);display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--muted)}
</style>
</head>
<body>
<header>
  <div class="nav">
    <div class="brand"><span class="logo">OW</span>OpenWeights Edge Registry</div>
    <div style="display:flex;align-items:center;gap:10px">
      <span class="badge">● Edge CDN Operational · 10 Gbps</span>
      <span style="font-size:12px;color:var(--muted)">TLS 1.3 · HTTP/2</span>
    </div>
  </div>
</header>
<main class="wrap">
  <section class="hero">
    <div class="hero-card">
      <h1>Open-Weight AI Model Mirror</h1>
      <p>High-throughput read-only distribution node for open-weight LLMs, multimodal checkpoints, and GGUF quantizations with deterministic SHA-256 verification.</p>
      <div class="stats">
        <div class="stat"><b>42.8 TB</b><span>Monthly Egress</span></div>
        <div class="stat"><b>99.98%</b><span>30-Day Uptime</span></div>
        <div class="stat"><b>148</b><span>Verified Checkpoints</span></div>
      </div>
    </div>
    <div class="hero-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px">
      <div>
        <div style="font-size:13px;font-weight:600;margin-bottom:6px">Quick CLI Pull</div>
        <div class="cmd-box">
          <div class="cmd-head"><span>bash</span><button class="btn" style="padding:3px 8px;font-size:11px" onclick="copyStr('curl -fLO https://'+location.host+'/download/llama-3.1-70b.bf16',this)">Copy</button></div>
          <code>curl -fLO https://mirror/download/llama-3.1-70b.bf16</code>
        </div>
      </div>
      <div style="font-size:12px;color:var(--muted)">Synced hourly from upstream Safetensors &amp; GGUF registries. Resume-capable range requests enabled.</div>
    </div>
  </section>

  <section class="controls">
    <input id="q" class="search" type="search" placeholder="Filter models by name, architecture, quantization (e.g. Llama, DeepSeek, GGUF)...">
    <div class="tabs" id="tabs">
      <button class="tab active" data-cat="all">All Models</button>
      <button class="tab" data-cat="llm">LLM</button>
      <button class="tab" data-cat="code">Code</button>
      <button class="tab" data-cat="vision">Vision</button>
      <button class="tab" data-cat="audio">Audio</button>
    </div>
  </section>

  <section class="grid" id="grid"></section>

  <footer>
    <span>OpenWeights Research Mirror · Non-commercial checkpoint distribution</span>
    <span>Protocol: HTTP/2 · Brotli/Zstd · SHA-256 Verified</span>
  </footer>
</main>

<dialog id="dlg">
  <div class="dlg-h"><strong id="d-name"></strong><button class="btn" onclick="dlg.close()">Close</button></div>
  <div class="dlg-b">
    <div style="color:var(--muted)" id="d-meta"></div>
    <div><div style="font-size:11px;color:var(--muted);margin-bottom:4px">SHA-256 Digest</div><div class="code" id="d-sha"></div></div>
    <div><div style="font-size:11px;color:var(--muted);margin-bottom:4px">CLI Pull Command</div><div class="code" id="d-cmd"></div></div>
    <div style="display:flex;justify-content:flex-end;gap:8px">
      <button class="btn" id="d-copy">Copy Command</button>
      <a class="btn btn-primary" id="d-dl" href="#">Direct Download</a>
    </div>
  </div>
</dialog>

<script>
const MODELS=[
  {id:"llama70b",cat:"llm",name:"Meta-Llama-3.1-70B-Instruct",org:"meta-llama · GGUF Q8_0",size:"74.9 GB",pulls:"182.4k",desc:"Instruction-tuned 70B multilingual model quantized to Q8_0 with zero-loss attention heads.",tags:["GGUF","Q8_0","128K ctx","Apache/Llama"],sha:"8f2a9c4e1b7d30a5e94c8a2d4f6b1e0a9c3d7f2a8b1e4c6d0a9f3e2b7c5d8a14",href:"/download/llama-3.1-70b.bf16"},
  {id:"deepseekr1",cat:"llm",name:"DeepSeek-R1-Distill-Qwen-32B",org:"deepseek-ai · Safetensors FP16",size:"65.4 GB",pulls:"241.9k",desc:"Reasoning-focused distilled checkpoint excelling at mathematical proof synthesis and code verification.",tags:["Safetensors","BF16","Reasoning","MIT"],sha:"3c91d4b8e2f0a761c5d8b3e9a204f7c1d6e8a9b0c2f4d1e7a3b5c9f0e1d2a4b6",href:"/download/llama-3.1-70b.bf16"},
  {id:"llama8b",cat:"llm",name:"Meta-Llama-3.1-8B-Instruct",org:"meta-llama · Safetensors FP16",size:"16.1 GB",pulls:"514.2k",desc:"Compact edge-ready 8B checkpoint optimized for single-GPU inference and speculative decoding.",tags:["Safetensors","FP16","8B","Edge"],sha:"5e17b0c9d3a4f82e6c1b9a0d4f7e2c8a1b5d9f3e6a0c4b8d2e7f1a9c3b5d0e28",href:"/download/llama-3.1-8b.safetensors"},
  {id:"qwen25coder",cat:"code",name:"Qwen2.5-Coder-32B-Instruct",org:"Qwen · GGUF Q6_K",size:"26.8 GB",pulls:"163.7k",desc:"Repository-scale code generation and refactoring model supporting 92 programming languages.",tags:["GGUF","Q6_K","Code","Apache-2.0"],sha:"9a4c6e1b2d8f0a3e7c5b9d1f4a8e2c6b0d3f7a1e5c9b2d4f8a0e3c7b1d5f9a24",href:"/download/llama-3.1-8b.safetensors"},
  {id:"fluxdev",cat:"vision",name:"FLUX.1-dev-fp8-checkpoint",org:"black-forest-labs · FP8 E4M3",size:"11.9 GB",pulls:"98.6k",desc:"12B rectified-flow diffusion transformer checkpoint quantized for 16GB VRAM workstations.",tags:["FP8","Diffusion","12B","Vision"],sha:"1b8d4f2a6c0e9b3d7f1a5c8e2b4d6f0a9c3e7b1d5f8a2c4e6b0d9f3a7c1e5b82",href:"/download/llama-3.1-8b.safetensors"},
  {id:"whisperv3",cat:"audio",name:"Whisper-Large-v3-Turbo",org:"openai · Safetensors FP16",size:"1.62 GB",pulls:"329.1k",desc:"Pruned 4-decoder-layer speech recognition model delivering 8x faster multilingual transcription.",tags:["ASR","Multilingual","FP16","MIT"],sha:"7d2f9a4c6e1b8d0f3a5c7e9b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d90",href:"/download/llama-3.1-8b.safetensors"}
];
let curCat="all";
const grid=document.getElementById("grid"),q=document.getElementById("q"),dlg=document.getElementById("dlg");
function render(){
  const kw=(q.value||"").trim().toLowerCase();
  const list=MODELS.filter(m=>(curCat==="all"||m.cat===curCat)&&(!kw||JSON.stringify(m).toLowerCase().includes(kw)));
  grid.innerHTML=list.map(m=>'<article class="card"><div class="card-top"><div><div class="m-title">'+m.name+'</div><div class="m-org">'+m.org+'</div></div><span class="pill">'+m.size+'</span></div><p class="m-desc">'+m.desc+'</p><div class="tags">'+m.tags.map(t=>'<span class="tag">'+t+'</span>').join("")+'</div><div class="card-foot"><span class="meta">↓ '+m.pulls+' pulls</span><div class="actions"><button class="btn" onclick="inspectModel(\''+m.id+'\')">SHA256 / CLI</button><a class="btn btn-primary" href="'+m.href+'">Download</a></div></div></article>').join("")||'<div style="color:var(--muted);padding:32px;text-align:center;grid-column:1/-1">No matching checkpoints found.</div>';
}
function inspectModel(id){
  const m=MODELS.find(x=>x.id===id);if(!m)return;
  document.getElementById("d-name").textContent=m.name;
  document.getElementById("d-meta").textContent=m.org+" · "+m.size+" · "+m.pulls+" pulls";
  document.getElementById("d-sha").textContent=m.sha;
  const cmd="curl -fLO https://"+location.host+m.href;
  document.getElementById("d-cmd").textContent=cmd;
  document.getElementById("d-dl").href=m.href;
  document.getElementById("d-copy").onclick=function(){copyStr(cmd,this)};
  dlg.showModal();
}
function copyStr(s,btn){
  if(navigator.clipboard)navigator.clipboard.writeText(s);
  const old=btn.textContent;btn.textContent="Copied!";setTimeout(()=>btn.textContent=old,1400);
}
document.getElementById("tabs").onclick=e=>{
  const b=e.target.closest(".tab");if(!b)return;
  document.querySelectorAll(".tab").forEach(x=>x.classList.remove("active"));
  b.classList.add("active");curCat=b.dataset.cat;render();
};
q.oninput=render;render();
</script>
</body>
</html>`

// VideoStreamDecoyHTML is a cinema-grade 4K creator video streaming showcase
// decoy template with category filters, hero banner, bitrate badges, and an
// interactive HTML5 preview player modal (zero external dependencies).
const VideoStreamDecoyHTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>VeloStream — 4K HDR Creator Cinema &amp; Footage Library</title>
<style>
  :root{--bg:#0a0a0d;--card:#141419;--border:#23232c;--text:#f4f4f8;--muted:#9898a8;--accent:#e11d48;--accent2:#fb7185}
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;background:var(--bg);color:var(--text);min-height:100vh}
  header{position:sticky;top:0;z-index:20;background:rgba(10,10,13,.86);backdrop-filter:blur(14px);border-bottom:1px solid var(--border)}
  .bar{max-width:1180px;margin:0 auto;padding:14px 20px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
  .brand{display:flex;align-items:center;gap:10px;font-weight:750;font-size:16px;letter-spacing:-.02em}
  .play-dot{width:28px;height:28px;border-radius:8px;background:linear-gradient(135deg,#e11d48,#f97316);display:grid;place-items:center;color:#fff;font-size:12px}
  .nav-pills{display:flex;gap:6px;flex-wrap:wrap}
  .pill{background:transparent;border:1px solid var(--border);color:var(--muted);padding:6px 13px;border-radius:999px;font-size:12px;cursor:pointer;transition:.15s}
  .pill.active,.pill:hover{background:rgba(225,29,72,.16);border-color:var(--accent);color:#fff}
  .wrap{max-width:1180px;margin:0 auto;padding:22px 20px 64px}
  .hero{position:relative;border-radius:18px;overflow:hidden;border:1px solid var(--border);background:linear-gradient(125deg,#1f1024 0%,#14162b 48%,#0f1c2e 100%);padding:34px 28px;margin-bottom:26px;display:grid;grid-template-columns:1.3fr 1fr;gap:20px;align-items:center}
  @media(max-width:820px){.hero{grid-template-columns:1fr}}
  .eyebrow{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:#fda4af;background:rgba(225,29,72,.18);border:1px solid rgba(225,29,72,.35);padding:3px 10px;border-radius:999px;margin-bottom:12px}
  .hero h1{margin:0 0 10px;font-size:28px;line-height:1.2;letter-spacing:-.02em}
  .hero p{margin:0 0 18px;color:var(--muted);font-size:14px;max-width:520px}
  .hero-actions{display:flex;gap:10px;flex-wrap:wrap}
  .btn{border:1px solid var(--border);background:#1b1b23;color:#fff;padding:9px 16px;border-radius:10px;font-size:13px;font-weight:550;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
  .btn-main{background:var(--accent);border-color:var(--accent)}
  .btn-main:hover{background:#be123c}
  .telemetry{background:rgba(10,10,13,.55);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:16px;display:grid;grid-template-columns:1fr 1fr;gap:12px;font-size:12px}
  .t-cell b{display:block;font-size:16px;color:#fff;font-variant-numeric:tabular-nums}
  .t-cell span{color:var(--muted);font-size:11px}
  .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
  @media(max-width:960px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media(max-width:600px){.grid{grid-template-columns:1fr}}
  .vcard{background:var(--card);border:1px solid var(--border);border-radius:14px;overflow:hidden;cursor:pointer;transition:.18s;display:flex;flex-direction:column}
  .vcard:hover{transform:translateY(-3px);border-color:#3b3b4c;box-shadow:0 14px 32px rgba(0,0,0,.45)}
  .thumb{aspect-ratio:16/9;position:relative;display:flex;align-items:center;justify-content:center;overflow:hidden}
  .play-ring{width:46px;height:46px;border-radius:50%;background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.35);display:grid;place-items:center;color:#fff;font-size:16px;backdrop-filter:blur(6px);transition:.18s}
  .vcard:hover .play-ring{transform:scale(1.1);background:var(--accent);border-color:var(--accent)}
  .dur{position:absolute;right:10px;bottom:10px;font-size:11px;font-family:ui-monospace,monospace;background:rgba(0,0,0,.74);padding:2px 6px;border-radius:5px}
  .qtag{position:absolute;left:10px;top:10px;font-size:10px;font-weight:700;letter-spacing:.03em;background:rgba(0,0,0,.72);border:1px solid rgba(255,255,255,.2);padding:2px 7px;border-radius:5px}
  .vbody{padding:14px;display:flex;flex-direction:column;gap:6px}
  .vtitle{font-size:14px;font-weight:600;color:#fff}
  .vmeta{font-size:12px;color:var(--muted);display:flex;justify-content:space-between}
  dialog{background:#111116;color:#fff;border:1px solid var(--border);border-radius:16px;padding:0;max-width:760px;width:94%;box-shadow:0 28px 70px rgba(0,0,0,.75)}
  dialog::backdrop{background:rgba(0,0,0,.78);backdrop-filter:blur(6px)}
  .p-screen{aspect-ratio:16/9;background:#050508;position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;overflow:hidden}
  .wave{display:flex;gap:4px;align-items:flex-end;height:36px}
  .wave i{width:4px;background:var(--accent2);border-radius:3px;animation:eq 1.1s ease-in-out infinite}
  .wave i:nth-child(2){animation-delay:.15s}.wave i:nth-child(3){animation-delay:.3s}.wave i:nth-child(4){animation-delay:.45s}.wave i:nth-child(5){animation-delay:.6s}
  @keyframes eq{0%,100%{height:8px}50%{height:34px}}
  .p-bar{padding:14px 18px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px}
  select{background:#1b1b24;color:#fff;border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:12px}
  footer{margin-top:46px;padding-top:18px;border-top:1px solid var(--border);display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--muted)}
</style>
</head>
<body>
<header>
  <div class="bar">
    <div class="brand"><span class="play-dot">▶</span>VeloStream 4K</div>
    <div class="nav-pills" id="cats">
      <button class="pill active" data-c="all">All Reels</button>
      <button class="pill" data-c="doc">4K Documentary</button>
      <button class="pill" data-c="aerial">Aerial Timelapse</button>
      <button class="pill" data-c="tech">Hardware Lab</button>
      <button class="pill" data-c="audio">Spatial Audio</button>
    </div>
  </div>
</header>
<main class="wrap">
  <section class="hero">
    <div>
      <span class="eyebrow">● Featured 4K HDR10+ Master</span>
      <h1>Nordic Fjords — Winter Aurora in 60fps</h1>
      <p>Stream uncompressed creator masters, RAW color-grading reference reels, and high-bitrate HLS test feeds directly from our edge media nodes.</p>
      <div class="hero-actions">
        <button class="btn btn-main" onclick="openPlayer(0)">▶ Play Reference Stream</button>
        <button class="btn" onclick="openPlayer(2)">Browse 4K Test Reels</button>
      </div>
    </div>
    <div class="telemetry">
      <div class="t-cell"><b>48 Mbps</b><span>Peak HLS Bitrate</span></div>
      <div class="t-cell"><b>AV1 / HEVC</b><span>10-bit HDR Pipeline</span></div>
      <div class="t-cell"><b>HTTP/2</b><span>Adaptive Segment CDN</span></div>
      <div class="t-cell"><b>18 ms</b><span>Edge Buffer Latency</span></div>
    </div>
  </section>

  <section class="grid" id="grid"></section>

  <footer>
    <span>VeloStream Media CDN · Independent 4K Creator Showcase</span>
    <span>HLS / DASH Edge Delivery · TLS 1.3</span>
  </footer>
</main>

<dialog id="pdlg">
  <div class="p-screen" id="p-bg">
    <div class="wave"><i></i><i></i><i></i><i></i><i></i></div>
    <div id="p-title" style="font-size:18px;font-weight:700;text-align:center;padding:0 16px"></div>
    <div id="p-sub" style="font-size:12px;color:#cbd5e1"></div>
  </div>
  <div class="p-bar">
    <div style="display:flex;align-items:center;gap:10px;font-size:12px;color:var(--muted)">
      <span>Stream Quality:</span>
      <select id="qsel" onchange="updateBitrate()">
        <option value="2160p60 HDR · 48.2 Mbps (AV1)">4K 2160p60 HDR</option>
        <option value="1440p60 · 22.5 Mbps (HEVC)">2K 1440p60</option>
        <option value="1080p60 · 11.4 Mbps (H.264)">1080p60</option>
      </select>
      <span id="p-rate" style="font-family:ui-monospace,monospace;color:#34d399"></span>
    </div>
    <button class="btn" onclick="pdlg.close()">Close Player</button>
  </div>
</dialog>

<script>
const VIDEOS=[
  {c:"doc",title:"Nordic Fjords — Winter Aurora Master",author:"Studio Svalbard",dur:"14:28",q:"4K HDR · 60fps",rate:"48 Mbps",bg:"linear-gradient(135deg,#0f2942,#1e1b4b,#311042)"},
  {c:"aerial",title:"Tokyo Shibuya Rain — Night Drone Reel",author:"Kuroda Aerials",dur:"08:42",q:"4K 60fps",rate:"42 Mbps",bg:"linear-gradient(135deg,#2a1026,#4c1d3d,#1e293b)"},
  {c:"tech",title:"Liquid-Cooled Rack Acoustics & Thermal Scan",author:"CoreBench Lab",dur:"19:15",q:"4K AV1",rate:"35 Mbps",bg:"linear-gradient(135deg,#0c262b,#134e4a,#0f172a)"},
  {c:"aerial",title:"Patagonia Glaciers — 8K Downsampled Timelapse",author:"Andes Cinema",dur:"11:04",q:"4K HDR10+",rate:"51 Mbps",bg:"linear-gradient(135deg,#10253f,#1d4ed8,#0f172a)"},
  {c:"audio",title:"Kyoto Bamboo Forest — Ambisonic Binaural Field",author:"Acoustic North",dur:"24:50",q:"Dolby Atmos · 4K",rate:"32 Mbps",bg:"linear-gradient(135deg,#0d261b,#14532d,#091410)"},
  {c:"doc",title:"Deep Sea Hydrothermal Vents — ROV Archive",author:"Pelagic Research",dur:"16:33",q:"4K 60fps",rate:"44 Mbps",bg:"linear-gradient(135deg,#0b132b,#1c2541,#3a506b)"}
];
let cur="all";
const grid=document.getElementById("grid"),pdlg=document.getElementById("pdlg");
function render(){
  const list=VIDEOS.filter(v=>cur==="all"||v.c===cur);
  grid.innerHTML=list.map((v,idx)=>'<article class="vcard" onclick="openPlayer('+VIDEOS.indexOf(v)+')"><div class="thumb" style="background:'+v.bg+'"><span class="qtag">'+v.q+'</span><div class="play-ring">▶</div><span class="dur">'+v.dur+'</span></div><div class="vbody"><div class="vtitle">'+v.title+'</div><div class="vmeta"><span>'+v.author+'</span><span>'+v.rate+'</span></div></div></article>').join("");
}
function openPlayer(i){
  const v=VIDEOS[i];if(!v)return;
  document.getElementById("p-bg").style.background=v.bg;
  document.getElementById("p-title").textContent=v.title;
  document.getElementById("p-sub").textContent=v.author+" · "+v.dur+" · Edge HLS Ready";
  updateBitrate();pdlg.showModal();
}
function updateBitrate(){document.getElementById("p-rate").textContent=document.getElementById("qsel").value}
document.getElementById("cats").onclick=e=>{
  const b=e.target.closest(".pill");if(!b)return;
  document.querySelectorAll(".pill").forEach(x=>x.classList.remove("active"));
  b.classList.add("active");cur=b.dataset.c;render();
};
render();
</script>
</body>
</html>`

// TechBlogDecoyHTML is a clean, realistic engineering blog decoy template with
// light/dark toggle, topic filters, search, and full readable articles.
const TechBlogDecoyHTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>Systems &amp; Craft — Distributed Systems Engineering Notes</title>
<style>
  :root{--bg:#faf9f6;--card:#ffffff;--border:#e6e2d8;--text:#1c1917;--muted:#6b645c;--accent:#b45309;--code:#f3efe6}
  body.dark{--bg:#111110;--card:#1a1917;--border:#2b2926;--text:#edeae4;--muted:#9c958b;--accent:#f59e0b;--code:#22201d}
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Georgia,serif;background:var(--bg);color:var(--text);line-height:1.65;transition:background .2s,color .2s}
  header{border-bottom:1px solid var(--border);background:var(--card);position:sticky;top:0;z-index:20}
  .nav{max-width:960px;margin:0 auto;padding:14px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px}
  .brand{font-weight:750;font-size:16px;letter-spacing:-.02em;cursor:pointer}
  .btn{border:1px solid var(--border);background:transparent;color:var(--text);padding:6px 12px;border-radius:8px;font-size:12px;cursor:pointer}
  .btn:hover{border-color:var(--accent);color:var(--accent)}
  .wrap{max-width:960px;margin:0 auto;padding:30px 20px 72px;display:grid;grid-template-columns:2fr 1fr;gap:28px}
  @media(max-width:820px){.wrap{grid-template-columns:1fr}}
  .search{width:100%;padding:10px 14px;border-radius:10px;border:1px solid var(--border);background:var(--card);color:var(--text);font-size:13px;margin-bottom:16px;outline:none}
  .search:focus{border-color:var(--accent)}
  .tags{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:18px}
  .tag{font-size:12px;padding:4px 10px;border-radius:999px;border:1px solid var(--border);background:var(--card);color:var(--muted);cursor:pointer}
  .tag.active,.tag:hover{border-color:var(--accent);color:var(--accent)}
  .post{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:20px;margin-bottom:14px;cursor:pointer;transition:.15s}
  .post:hover{border-color:var(--accent)}
  .p-meta{font-size:12px;color:var(--muted);margin-bottom:6px;display:flex;gap:10px;flex-wrap:wrap}
  .post h2{margin:0 0 8px;font-size:18px;line-height:1.35}
  .post p{margin:0;font-size:14px;color:var(--muted)}
  aside .box{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px;margin-bottom:16px}
  aside h3{margin:0 0 8px;font-size:14px}
  aside p{margin:0;font-size:13px;color:var(--muted)}
  article.reader{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:28px}
  article.reader h1{margin:0 0 10px;font-size:24px;line-height:1.3}
  pre{background:var(--code);border:1px solid var(--border);border-radius:10px;padding:14px;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
  footer{max-width:960px;margin:0 auto;padding:20px;border-top:1px solid var(--border);font-size:12px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}
</style>
</head>
<body>
<header>
  <div class="nav">
    <div class="brand" onclick="showList()">Systems &amp; Craft</div>
    <div style="display:flex;gap:8px;align-items:center">
      <button class="btn" onclick="showList()">Articles</button>
      <button class="btn" id="modeBtn" onclick="toggleMode()">Dark Mode</button>
    </div>
  </div>
</header>
<div class="wrap">
  <main id="main"></main>
  <aside>
    <div class="box">
      <h3>About This Notebook</h3>
      <p>Field notes on Linux networking, TCP congestion control, TLS 1.3 handshake latency, and pragmatic infrastructure engineering.</p>
    </div>
    <div class="box">
      <h3>Popular Topics</h3>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
        <span class="tag" onclick="pickTag('Linux')">Linux</span>
        <span class="tag" onclick="pickTag('Networking')">Networking</span>
        <span class="tag" onclick="pickTag('TLS')">TLS</span>
        <span class="tag" onclick="pickTag('Go')">Go</span>
      </div>
    </div>
  </aside>
</div>
<footer>
  <span>© Systems &amp; Craft · Static Engineering Journal</span>
  <span>Served over HTTP/2 · TLS 1.3</span>
</footer>
<script>
const POSTS=[
  {id:1,tag:"Networking",date:"Dec 18, 2026",read:"6 min read",title:"Tuning Linux TCP Buffers & BBR for High-BDP Transpacific Links",summary:"Why default 4 MB socket buffers starve 1 Gbps flows across 180 ms RTT paths, and how fq + BBR stabilizes tail latency.",body:"<p>When bandwidth-delay product (BDP) exceeds default kernel receive windows, TCP throughput stalls well below link capacity even with zero packet loss. On a 180 ms transpacific path at 1 Gbps, the theoretical in-flight requirement is roughly 22.5 MB.</p><pre>net.core.default_qdisc = fq\nnet.ipv4.tcp_congestion_control = bbr\nnet.ipv4.tcp_rmem = 4096 87380 33554432\nnet.ipv4.tcp_wmem = 4096 65536 33554432</pre><p>Pairing pacing via <code>fq</code> with BBR avoids micro-burst bufferbloat at intermediate peering exchanges while keeping interactive SSH and HTTP/2 streams responsive under load.</p>"},
  {id:2,tag:"TLS",date:"Nov 29, 2026",read:"5 min read",title:"Zero-Downtime L4 SNI Multiplexing on Port 443",summary:"Routing multiple TLS 1.3 workloads behind a single port 443 entrypoint without double TLS termination.",body:"<p>Using Nginx's <code>ngx_stream_ssl_preread_module</code>, an edge gateway inspects only the unencrypted ClientHello SNI extension and forwards raw TCP frames to the matching local backend.</p><pre>stream {\n  map $ssl_preread_server_name $backend {\n    api.internal.example  127.0.0.1:8443;\n    default               127.0.0.1:444;\n  }\n}</pre><p>This keeps end-to-end TLS 1.3 certificates intact at the application layer while letting ACME HTTP-01 challenges renew seamlessly over port 80.</p>"},
  {id:3,tag:"Go",date:"Nov 12, 2026",read:"7 min read",title:"Bounded Concurrency Patterns for Resilient Go Network Probes",summary:"Preventing goroutine leaks, socket exhaustion, and noisy burst traffic when monitoring hundreds of edge hosts.",body:"<p>Unbounded fan-out probes quickly trigger file-descriptor limits and upstream IDS alerts. A buffered channel semaphore combined with per-request context deadlines keeps memory flat and traffic polite.</p><pre>sem := make(chan struct{}, 25)\nfor _, host := range hosts {\n  sem <- struct{}{}\n  go func(h string) {\n    defer func() { <-sem }()\n    probe(ctx, h)\n  }(host)\n}</pre><p>Always prefer deterministic sorting and atomic file swaps when persisting probe snapshots to disk.</p>"},
  {id:4,tag:"Linux",date:"Oct 24, 2026",read:"4 min read",title:"Atomic Configuration Reloads with Systemd and Rollback Guards",summary:"Validating rendered Nginx and Caddy configs before reload so a typo never leaves an edge node unreachable.",body:"<p>Before replacing a live configuration file, write to a temporary file, run <code>nginx -t</code> or <code>caddy validate</code>, back up the last known-good version, and automatically restore on any non-zero exit code.</p>"}
];
let curTag="all",kw="";
const main=document.getElementById("main");
function showList(){
  const list=POSTS.filter(p=>(curTag==="all"||p.tag===curTag)&&(!kw||(p.title+p.summary+p.tag).toLowerCase().includes(kw)));
  main.innerHTML='<input class="search" placeholder="Search engineering articles..." value="'+kw.replace(/"/g,"&quot;")+'" oninput="kw=this.value.toLowerCase();showList()"><div class="tags">'+["all","Networking","TLS","Go","Linux"].map(t=>'<button class="tag '+(curTag===t?"active":"")+'" onclick="pickTag(\''+t+'\')">'+(t==="all"?"All Topics":t)+'</button>').join("")+'</div>'+list.map(p=>'<div class="post" onclick="showPost('+p.id+')"><div class="p-meta"><span>'+p.tag+'</span><span>·</span><span>'+p.date+'</span><span>·</span><span>'+p.read+'</span></div><h2>'+p.title+'</h2><p>'+p.summary+'</p></div>').join("");
}
function showPost(id){
  const p=POSTS.find(x=>x.id===id);if(!p)return;
  main.innerHTML='<article class="reader"><button class="btn" style="margin-bottom:16px" onclick="showList()">← Back to Articles</button><div class="p-meta"><span>'+p.tag+'</span><span>·</span><span>'+p.date+'</span><span>·</span><span>'+p.read+'</span></div><h1>'+p.title+'</h1>'+p.body+'</article>';
  scrollTo({top:0,behavior:"smooth"});
}
function pickTag(t){curTag=t;showList()}
function toggleMode(){document.body.classList.toggle("dark");document.getElementById("modeBtn").textContent=document.body.classList.contains("dark")?"Light Mode":"Dark Mode"}
showList();
</script>
</body>
</html>`
