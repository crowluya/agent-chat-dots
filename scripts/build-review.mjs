import { copyFile, mkdir, writeFile } from "node:fs/promises";
const cases = [
  [
    "chat-原型1",
    1586,
    992,
    "/chat/groups/fruit",
    "群聊与设置抽屉；头像以本地矢量组件替代。",
  ],
  [
    "chat-原型2",
    1586,
    992,
    "/chat/direct/frontend",
    "私聊与智能体信息；PR 图片使用结构化卡片。",
  ],
  [
    "智能体-1",
    1672,
    941,
    "/agents",
    "未选中空态；插画使用 CSS/SVG 重建，尚有视觉差异。",
  ],
  [
    "智能体-2",
    1672,
    941,
    "/agents/frontend",
    "基础资料、角色、模型、工具、关系与活动。",
  ],
  [
    "智能体-3",
    1672,
    941,
    "/agents/frontend/config",
    "配置与能力；无依据的权限操作和评测反馈已排除。",
  ],
  [
    "工具-1",
    1672,
    941,
    "/tools/mcp",
    "MCP/Skills 列表；演示工具数量与原图可能不同。收藏暂缓。",
  ],
  [
    "工具-2",
    1672,
    941,
    "/tools/mcp/github",
    "MCP 详情；停用暂缓，连接测试不伪造成功。",
  ],
  [
    "工具-3",
    1672,
    941,
    "/tools/skills/playwright-cli",
    "Skill 详情与内容编辑；依赖检查为标注的演示记录。",
  ],
  [
    "工作台-1",
    1672,
    941,
    "/workspace/projects",
    "项目列表及详情弹窗；保持统一六导航。",
  ],
  [
    "工作台-2",
    1672,
    941,
    "/workspace/issues",
    "已确认例外：使用全部/给人的/给智能体的、筛选、七状态表格。",
  ],
  [
    "工作台-3",
    1672,
    941,
    "/workspace/automations",
    "自动化卡片、触发配置与执行详情。",
  ],
  [
    "运行时-1",
    1672,
    941,
    "/runtimes/Claude",
    "已确认例外：只读；未知模型成本显示未提供，不填 0。",
  ],
  [
    "统计-1",
    1652,
    952,
    "/statistics/usage",
    "Token 汇总、趋势与排名；演示总量和 CSV 使用同一份数据。",
  ],
  [
    "统计-2",
    1679,
    937,
    "/statistics/quota",
    "已确认例外：额度、余额、重置暂缓，显示说明。",
  ],
  [
    "自动化号-1",
    1672,
    941,
    "/chat/system/automations",
    "图文报告流；仅本地演示，不创建外部消息平台。",
  ],
  [
    "项目号-1",
    1672,
    941,
    "/chat/system/projects",
    "最新版未选项目空态；红数字=待审核 Issue，小点=动态。",
  ],
  [
    "项目号-2",
    1672,
    941,
    "/chat/system/projects/fruit",
    "只保留 Issue 通知；图片素材使用本地矢量示意。",
  ],
];
const site = "output/prototype/site";
await mkdir(site + "/references", { recursive: true });
for (const [name] of cases)
  await copyFile(`docs/prototypes/${name}.png`, `${site}/references/${name}.png`);
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>agent-chat-sol · 原型对照</title><style>
*{box-sizing:border-box}body{margin:0;background:#edf2f8;color:#18263a;font:14px -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif}header{padding:20px 24px;background:#fff;border-bottom:1px solid #dce5ee;display:flex;gap:15px;align-items:center;flex-wrap:wrap}h1{font-size:19px;margin:0}select,button{font:inherit;padding:8px 12px;border:1px solid #d7e0ed;background:white;border-radius:7px;color:#1c3556;cursor:pointer}button.active{color:#0664ff;background:#e8f0ff}header a{margin-left:auto;color:#0664ff}p{margin:0;padding:13px 24px;color:#61738b;line-height:1.7}.warning{color:#836822;background:#fff8e2;padding:9px 24px;font-size:12px}.comparison{display:grid;grid-template-columns:1fr 1fr;gap:18px;padding:5px 20px 25px}.comparison.overlay{display:block}.panel{min-width:0}.panel h2{font-size:13px;font-weight:500;color:#71819a;display:flex;justify-content:space-between}.viewport{position:relative;overflow:hidden;background:#fff;border:1px solid #dae4f0;border-radius:7px;box-shadow:0 5px 20px #334b7010}.viewport img,.viewport iframe{position:absolute;top:0;left:0;border:0;transform-origin:top left;max-width:none}.overlay .reference-panel{display:none}.overlay .render-panel .reference-overlay{display:block;z-index:2;pointer-events:none;opacity:.5}.reference-overlay{display:none}.overlay-controls{display:none}.overlay-mode .overlay-controls{display:flex;align-items:center;gap:6px}.caption{font-size:12px;color:#778aa4}@media(max-width:800px){.comparison{grid-template-columns:1fr}header{padding:14px}.comparison{padding:0 12px 20px}p{padding:12px}}
</style></head><body><header><h1>agent-chat-sol · 原图对照</h1><select id="page" aria-label="选择原型页面"></select><button id="side" class="active">并排</button><button id="overlay">叠加</button><label class="overlay-controls">原图透明度 <input type="range" min="0" max="100" value="50" id="opacity" aria-label="原图透明度"></label><a href="agent-chat-sol.html" target="_blank">独立打开交互原型 ↗</a></header><div class="warning">当前为可交互前端首版，使用本地演示数据。对照工具供人工检查；尚未通过像素级或独立 QA 验收。</div><p id="notes"></p><div class="comparison" id="comparison"><section class="panel reference-panel"><h2>用户原图 <span class="size"></span></h2><div class="viewport"><img id="reference" alt="用户原型参考图"></div></section><section class="panel render-panel"><h2>当前实现 · 可直接操作 <span class="size"></span></h2><div class="viewport"><iframe title="当前实现" id="preview"></iframe><img class="reference-overlay" id="overlay-image" alt="叠加原图"></div></section></div><p class="caption">按原图尺寸设置 iframe 视口，再等比例缩放。切换页面不会访问 Multica；工具、消息和运行结果均为演示。</p><script>
const cases=${JSON.stringify(cases)}; const select=document.getElementById('page'); const frame=document.getElementById('preview');
cases.forEach((c,i)=>{const o=document.createElement('option');o.value=i;o.textContent=c[0];select.append(o)});
function resize(){const c=cases[Number(select.value)];document.querySelectorAll('.viewport').forEach(v=>{const scale=v.clientWidth/c[1];v.style.height=c[2]*scale+'px';v.querySelectorAll('img,iframe').forEach(el=>{el.style.width=c[1]+'px';el.style.height=c[2]+'px';el.style.transform='scale('+scale+')'})});}
function change(){const c=cases[Number(select.value)];document.querySelectorAll('.size').forEach(n=>n.textContent=c[1]+' × '+c[2]);document.getElementById('reference').src='references/'+c[0]+'.png';document.getElementById('overlay-image').src='references/'+c[0]+'.png';frame.src='agent-chat-sol.html#'+c[3];document.getElementById('notes').textContent=c[4];resize();}
select.addEventListener('change',change);new ResizeObserver(resize).observe(document.getElementById('comparison'));document.getElementById('side').onclick=()=>{document.getElementById('comparison').classList.remove('overlay');document.body.classList.remove('overlay-mode');document.getElementById('side').classList.add('active');document.getElementById('overlay').classList.remove('active');resize()};document.getElementById('overlay').onclick=()=>{document.getElementById('comparison').classList.add('overlay');document.body.classList.add('overlay-mode');document.getElementById('overlay').classList.add('active');document.getElementById('side').classList.remove('active');resize()};document.getElementById('opacity').oninput=e=>document.getElementById('overlay-image').style.opacity=e.target.value/100;change();
</script></body></html>`;
await writeFile(site + "/prototype-review.html", html);
console.log(`Prototype review: ${cases.length} reference states`);
