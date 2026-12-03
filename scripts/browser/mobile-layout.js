async (page) => {
  await page.goto("http://127.0.0.1:4484/"); await page.reload();
  const paths = [['chat','/chat','.conversation'],['agents','/agents','.agent-select'],['discover','/discover','.mobile-home'],['desk','/desk','.mobile-home'],['me','/me','.mobile-profile'],['group','/chat/groups/44444444-4444-4444-8444-444444444444','.issue-group-room .message'],['direct','/chat/direct/33333333-3333-4333-8333-333333333333','.messages .message']];
  const results=[];
  for (const [width,height] of [[360,800],[375,812],[390,844],[430,932],[1280,900]]) {
    await page.setViewportSize({width,height});
    for (const [name,hash,selector] of paths) {
      await page.goto('http://127.0.0.1:4484/#'+hash);
      await page.locator(selector).first().waitFor({state:'visible'});
      const result=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth, width:innerWidth, text:document.body.innerText.slice(-100), main:[...document.querySelectorAll('.secondary,#main-content')].map(e=>({display:getComputedStyle(e).display,width:Math.round(e.getBoundingClientRect().width)}))}));
      results.push({name,width,...result});
      if (width===390 || (name==='direct' && [375,1280].includes(width))) await page.screenshot({path:`output/mobile-sid767/${name}-${width}.png`});
    }
  }
  return results;
}
