"""Pixel regressions for terrain sharpness, camera changes and bridge perspective."""
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=os.getenv('HEADED') != '1')
    page = browser.new_page()
    page.goto(os.getenv('DOTS_TEST_URL', 'http://127.0.0.1:5173') + '/')
    page.on('pageerror', lambda error: print('Browser error:', error))
    page.wait_for_load_state('load')
    results = page.evaluate('''async () => {
      const {createTerrainArt} = await import('/src/app/terrain-art.ts');
      const {renderFrame} = await import('/src/render/renderer.ts');
      const atlas=new Image(); atlas.src='/art/terrain-pencil.png'; await atlas.decode();
      const emptyAtlas=new Image();
      const make=()=>{const c=document.createElement('canvas');c.width=512;c.height=256;return c;};
      const c=make(),ctx=c.getContext('2d'),art=createTerrainArt(ctx,emptyAtlas);
      const cliff={id:'cliff',kind:'obstacle',pos:{x:200,y:120},appearance:'rock',footprint:{kind:'rect',axis:{x:Math.cos(.5),y:Math.sin(.5)},halfWidth:8,halfHeight:5}};
      const state={dots:[],capturePoints:[],obstacles:[cliff]};
      const camera=(scale=16,flip=false)=>({scale,offsetX:256-200*scale,offsetY:128-120*scale,worldWidth:400,worldHeight:240,flip});
      const pixels=()=>new Uint8ClampedArray(ctx.getImageData(0,0,c.width,c.height).data);
      const draw=cam=>{ctx.clearRect(0,0,c.width,c.height);art.ground(cam,state);return pixels();};
      draw(camera(4));const sharp=draw(camera());
      const cliffCenterAlpha=sharp[(128*c.width+256)*4+3];
      let partial=0;for(let x=0;x<c.width;x++){const a=sharp[(128*c.width+x)*4+3];if(a>0&&a<255)partial++;}
      const coherence=[];
      for(const cam of [camera(), {...camera(),offsetX:camera().offsetX+37,offsetY:camera().offsetY-21}, {...camera(),offsetX:camera().offsetX+180,offsetY:camera().offsetY+75}, camera(16,true)]) {
        const warmed=draw(cam),fresh=make(),freshCtx=fresh.getContext('2d');
        createTerrainArt(freshCtx,emptyAtlas).ground(cam,state);
        const expected=freshCtx.getImageData(0,0,fresh.width,fresh.height).data;
        // Integer translation preserves coverage; composited pencil colors may round by two levels.
        coherence.push(warmed.every((v,i)=>i%4===3?v===expected[i]:Math.abs(v-expected[i])<=2));
      }
      draw(camera());
      const fractional=draw({...camera(),offsetX:camera().offsetX+37.25});
      let fractionalPartial=0;for(let x=0;x<c.width;x++){
        const alpha=fractional[(128*c.width+x)*4+3];if(alpha>0&&alpha<255)fractionalPartial++;
      }
      c.width=640;c.height=320;const resized=draw(camera());
      const fresh=document.createElement('canvas');fresh.width=640;fresh.height=320;
      createTerrainArt(fresh.getContext('2d'),emptyAtlas).ground(camera(),state);
      const expectedResized=fresh.getContext('2d').getImageData(0,0,640,320).data;
      coherence.push(resized.every((v,i)=>v===expectedResized[i]));
      const lateAtlas=new Image(), lateCanvas=make(),lateCtx=lateCanvas.getContext('2d');
      const isolated={...cliff,footprint:{kind:'circle',radius:8}};
      const isolatedState={...state,obstacles:[isolated]};
      const lateArt=createTerrainArt(lateCtx,lateAtlas);lateArt.ground(camera(),isolatedState);
      lateAtlas.src='/art/terrain-pencil.png';await lateAtlas.decode();
      lateCtx.clearRect(0,0,512,256);lateArt.ground(camera(),isolatedState);
      const loadedCanvas=make(),loadedCtx=loadedCanvas.getContext('2d');
      createTerrainArt(loadedCtx,lateAtlas).ground(camera(),isolatedState);
      const latePixels=lateCtx.getImageData(0,0,512,256).data,loadedPixels=loadedCtx.getImageData(0,0,512,256).data;
      coherence.push(latePixels.every((v,i)=>v===loadedPixels[i]));
      // Real loaded atlas enters the full field-rendering boundary; bridge plan is mirror-symmetric.
      const bridgeSymmetry=[],bridgeInk=[];
      for(const angle of [0,Math.PI/2]) {
        const bridgeCanvas=document.createElement('canvas');bridgeCanvas.width=256;bridgeCanvas.height=256;
        const bctx=bridgeCanvas.getContext('2d'),cam={scale:8,offsetX:0,offsetY:0,worldWidth:32,worldHeight:32,flip:false};
        const bstate={dots:[],capturePoints:[],obstacles:[],scenery:[{kind:'bridge',pos:{x:16,y:16},width:20,height:8,angle}]};
        renderFrame(bctx,bstate,cam,{width:256,height:256},undefined,createTerrainArt(bctx,atlas));
        const data=bctx.getImageData(0,0,256,256).data;
        let mismatch=0,total=0,ink=0;
        for(let y=30;y<226;y++)for(let x=30;x<226;x++){
          const a=(y*256+x)*4,b=angle===0?((255-y)*256+x)*4:(y*256+255-x)*4;
          if(Math.abs(data[a]-data[b])+Math.abs(data[a+1]-data[b+1])+Math.abs(data[a+2]-data[b+2])>12)mismatch++;
          if(data[a]!==data[0]||data[a+1]!==data[1]||data[a+2]!==data[2])ink++;
          total++;
        }
        bridgeSymmetry.push(mismatch/total);bridgeInk.push(ink);
      }
      return {partial,fractionalPartial,cliffCenterAlpha,coherence,bridgeSymmetry,bridgeInk};
    }''')
    print(results)
    failures=[]
    if results['cliffCenterAlpha'] != 255: failures.append('Cliff plateau must remain visible and opaque')
    if not 0 < results['partial'] <= 4: failures.append('Cliff edges must antialias at device-pixel resolution at high zoom')
    if not 0 < results['fractionalPartial'] <= 6: failures.append('Fractional panning must retain device-pixel cliff detail')
    if not all(results['coherence']): failures.append('Pan, zoom, flip, resize and atlas readiness must match fresh drawing')
    if not all(r < .02 for r in results['bridgeSymmetry']): failures.append('Bridge deck/parapets must read as an orthographic plan')
    if not all(ink > 1000 for ink in results['bridgeInk']): failures.append('Bridge decks must remain visible')
    assert not failures, failures
    browser.close()
