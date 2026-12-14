"""Overhead masonry appearance and continuous wall-footprint browser checks."""
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=os.getenv('HEADED') != '1')
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(os.getenv('DOTS_TEST_URL', 'http://127.0.0.1:5173') + '/')
    page.wait_for_load_state('load')
    result = page.evaluate('''async () => {
      const {renderFrame}=await import('/src/render/renderer.ts');
      const {createTerrainArt}=await import('/src/app/terrain-art.ts');
      const image=new Image();image.src='/art/terrain-pencil.png';await image.decode();
      const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;
      const ctx=canvas.getContext('2d'),cam={scale:8,offsetX:0,offsetY:0,worldWidth:32,worldHeight:32,flip:false};
      const wall=(x,y,footprint)=>({id:'wall',kind:'obstacle',appearance:'stone-wall',pos:{x,y},footprint});
      const paint=(obstacles,atlas=image)=>renderFrame(ctx,{dots:[],capturePoints:[],obstacles},cam,{width:256,height:256},undefined,createTerrainArt(ctx,atlas));
      const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
      const rect=wall(16,16,{kind:'rect',axis:{x:1,y:0},halfWidth:10,halfHeight:3});
      paint([rect]);const center=pixel(135,128);
      let rowDetail=0,columnDetail=0;
      for(let x=55;x<201;x++)if(pixel(x,128).some((v,i)=>v!==center[i]))rowDetail++;
      for(let y=109;y<147;y++)if(pixel(135,y).some((v,i)=>v!==center[i]))columnDetail++;
      const loaded=ctx.getImageData(0,0,256,256).data;
      paint([rect],new Image());const unavailable=ctx.getImageData(0,0,256,256).data;
      const sameWithoutArt=loaded.every((v,i)=>v===unavailable[i]);
      const roundA=wall(13,16,{kind:'circle',radius:5}),roundB=wall(19,16,{kind:'circle',radius:5});
      const join=wall(16,16,{kind:'rect',axis:{x:1,y:0},halfWidth:2,halfHeight:2});
      paint([roundA,roundB,join]);
      const mergedTop=pixel(128,120),roundTop=pixel(104,128);
      // An authored opening between two separate masonry ends remains exposed ground.
      paint([wall(7,16,{kind:'circle',radius:3}),wall(25,16,{kind:'circle',radius:3})]);
      const opening=pixel(128,128),ground=pixel(128,40);
      return {rowDetail,columnDetail,sameWithoutArt,mergedTop,roundTop,opening,ground};
    }''')
    print('Wall pixels:', result)
    assert result['rowDetail'] > 0, 'Overhead cap must show transverse stone joints'
    assert result['columnDetail'] == 0, 'The cap must show one top surface across its thickness'
    assert result['sameWithoutArt'], 'Masonry caps must retain their style without raster assets'
    assert result['mergedTop'] == result['roundTop'], 'Overlapping curved/rectangular walls must have a continuous top surface'
    assert result['opening'] == result['ground'], 'An authored gate opening must remain open ground'
    for dpr, width, height in [(1, 1440, 900), (2, 740, 420)]:
        context = browser.new_context(viewport={'width': width, 'height': height}, device_scale_factor=dpr)
        page = context.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        for scenario in ['castle', 'pass', 'hillfort']:
            page.goto(f"{os.getenv('DOTS_TEST_URL', 'http://127.0.0.1:5173')}/?scenario={scenario}&difficulty=easy&briefing=skip")
            page.wait_for_load_state('load')
            assert page.locator('#game').is_visible()
            page.screenshot(path=f'/tmp/walls-{scenario}-dpr{dpr}.png')
            page.mouse.move(width / 2, height / 2)
            page.keyboard.down('Control')
            for _ in range(3):
                page.mouse.wheel(0, -100)
                page.wait_for_timeout(100)
            page.keyboard.up('Control')
            page.screenshot(path=f'/tmp/walls-{scenario}-zoom-dpr{dpr}.png')
            assert not errors, errors
            print('PASS:', scenario, 'DPR', dpr, 'fit/zoom')
        context.close()
    browser.close()
