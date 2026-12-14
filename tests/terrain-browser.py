import os
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=os.getenv('HEADED') != '1')
    for dpr, width, height in [(1, 1440, 900), (2, 740, 420)]:
        context = browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=dpr)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: print('browser:', m.type, m.text) if m.type == 'error' else None)
        for scenario in ['hunt', 'ridge', 'outpost', 'wendle', 'castle', 'hillfort']:
            page.goto(f"{os.getenv('DOTS_TEST_URL', 'http://127.0.0.1:5173')}/?scenario={scenario}&difficulty=easy&briefing=skip")
            page.wait_for_load_state('load')
            page.wait_for_timeout(350)
            assert page.locator('#hud').is_visible()
            assert page.locator('#game').is_visible()
            assert not errors, errors
            page.screenshot(path=f'/tmp/terrain-{scenario}-dpr{dpr}.png')
            page.mouse.move(width/2, height/2)
            page.keyboard.down('Control')
            page.mouse.wheel(0, -400)
            page.wait_for_timeout(200)
            page.keyboard.up('Control')
            assert not errors, errors
            print(f'PASS: {scenario} DPR {dpr}, fit + zoom')
        atlas = page.evaluate('''async () => {
            const image = new Image(); image.src = '/art/terrain-pencil.png';
            await image.decode();
            const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
            const ctx = c.getContext('2d'); ctx.drawImage(image,0,0);
            const pixels = ctx.getImageData(0,0,c.width,c.height).data;
            let empty = 0, ink = 0;
            for(let i=3;i<pixels.length;i+=4) { if(pixels[i]===0) empty++; if(pixels[i]>100) ink++; }
            return { width:image.width,height:image.height,empty,ink };
        }''')
        assert atlas['width'] >= 512 and atlas['height'] >= 512 and atlas['empty'] > 1000 and atlas['ink'] > 1000, atlas
        print('PASS: production pencil atlas decodes and preserves transparency', atlas)
        context.close()
    context = browser.new_context(viewport={"width":1440,"height":900})
    context.route('**/art/terrain-pencil.png', lambda route: route.abort())
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(os.getenv('DOTS_TEST_URL', 'http://127.0.0.1:5173')+'/?scenario=hunt&briefing=skip')
    page.wait_for_load_state('load')
    assert page.locator('#hud').is_visible()
    assert not errors, errors
    page.screenshot(path='/tmp/terrain-fallback.png')
    print('PASS: missing atlas still leaves terrain and scenery playable')
    context.close()
    browser.close()
