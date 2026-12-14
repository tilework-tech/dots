import os
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser=p.chromium.launch()
    page=browser.new_page()
    page.goto(os.getenv('DOTS_TEST_URL', 'http://127.0.0.1:5173')+'/?scenario=hunt&briefing=skip')
    page.wait_for_load_state('load')
    result=page.evaluate('''async () => {
      const {createTerrainArt} = await import('/src/app/terrain-art.ts');
      const canvas=document.createElement('canvas'); canvas.width=100;canvas.height=100;
      const ctx=canvas.getContext('2d'), image=new Image();
      const art=createTerrainArt(ctx,image);
      const cam={scale:1,offsetX:0,offsetY:0,worldWidth:100,worldHeight:100,flip:false};
      const lake={id:'lake',kind:'obstacle',pos:{x:50,y:50},footprint:{kind:'circle',radius:20},appearance:'water'};
      const state={dots:[],capturePoints:[],obstacles:[lake]};
      const alpha=()=>ctx.getImageData(50,50,1,1).data[3];
      art.ground(cam,state);const before=alpha();
      state.obstacles.splice(0,1);ctx.clearRect(0,0,100,100);
      art.ground(cam,state);const removed=alpha();
      state.obstacles.push(lake);ctx.clearRect(0,0,100,100);
      art.ground(cam,state);const restored=alpha();
      return {before,removed,restored};
    }''')
    print(result)
    assert result['before'] == 255
    assert result['removed'] == 0, 'switched-off water must disappear with the same array identity'
    assert result['restored'] == 255
    browser.close()
