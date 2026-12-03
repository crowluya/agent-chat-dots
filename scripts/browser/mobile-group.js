async (page) => {
 const base='http://127.0.0.1:4484'; const group=base+'/#/chat/groups/44444444-4444-4444-8444-444444444444'; const check=(v,m)=>{if(!v)throw Error(m)};
 await page.setViewportSize({width:390,height:844}); await page.goto(group); await page.reload();
 await page.locator('.image-attachment img').waitFor({state:'visible'});
 const identities=await page.locator('.message [data-agent-id]').evaluateAll(es=>es.map(e=>({id:e.getAttribute('data-agent-id'),avatar:e.textContent.trim()})));
 check(identities.some(a=>a.avatar==='🦄')&&identities.some(a=>a.avatar==='🐯'),'two native identities in history');
 await page.locator('.messages').evaluate(e=>{e.scrollTop=50});
 const before=await page.locator('.messages').evaluate(e=>e.scrollTop);check(before>0,'nonzero scroll setup');
 await page.locator('.image-attachment').click(); await page.locator('.file-preview-image').waitFor(); await page.getByRole('button',{name:'关闭弹窗'}).click();
 const after=await page.locator('.messages').evaluate(e=>e.scrollTop);check(Math.abs(before-after)<2,'group nonzero scroll restore');
 await page.getByLabel('群记录与记忆',{exact:true}).click();
 await page.getByRole('button',{name:'编辑群设置',exact:true}).click();
 await page.getByRole('dialog').waitFor();
 const picker=await page.getByRole('dialog').locator('[data-agent-id]').evaluateAll(es=>es.map(e=>({id:e.getAttribute('data-agent-id'),avatar:e.textContent.trim()})));
 check(picker.some(a=>a.avatar==='🦄')&&picker.some(a=>a.avatar==='🐯'),'two native identities in settings');
 const overflow=await page.getByRole('dialog').evaluate(e=>e.scrollWidth>e.clientWidth);check(!overflow,'settings overflow');
 await page.getByRole('checkbox',{name:'选择hermes-researcher',exact:true}).uncheck(); await page.getByRole('checkbox',{name:'选择hermes-researcher',exact:true}).check();
 await page.screenshot({path:'output/mobile-sid767/group-settings-390.png'});await page.keyboard.press('Escape');
 await page.getByLabel('插入表情',{exact:true}).click(); await page.getByRole('button',{name:'插入👍',exact:true}).click();
 await page.getByRole('button',{name:'提及群成员',exact:true}).click(); await page.locator('.inline-mention-picker button').filter({hasText:'hermes-researcher'}).click();
 const draft=await page.getByRole('textbox',{name:'消息内容',exact:true}).textContent();check(draft.includes('👍')&&draft.includes('@hermes-researcher'),'emoji/mention');
 await page.getByRole('textbox',{name:'消息内容',exact:true}).focus(); await page.setViewportSize({width:390,height:430}); await page.waitForFunction(() => document.querySelector('.app-shell').getBoundingClientRect().height <= innerHeight);
 const keyboard=await page.getByRole('button',{name:'发送群消息',exact:true}).evaluate(e=>({bottom:e.getBoundingClientRect().bottom,height:innerHeight,enabled:!e.disabled}));check(keyboard.bottom<=keyboard.height&&keyboard.enabled,'keyboard-size viewport composer');
 await page.screenshot({path:'output/mobile-sid767/keyboard-viewport-390.png'});
 await page.setViewportSize({width:390,height:844}); await page.getByRole('button',{name:'返回聊天列表',exact:true}).click(); await page.locator('.conversation').first().waitFor({state:'visible'});
 await page.locator('[data-conversation-kind="group"]').click(); await page.locator('.issue-group-room').waitFor({state:'visible'}); await page.goBack(); await page.locator('.conversation').first().waitFor({state:'visible'});
 return {identities,settingsIdentities:picker,scroll:{before,after},settings:{overflow,memberToggle:true},input:{draft,keyboard},browserBack:true};
}
