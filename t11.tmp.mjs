import puppeteer from 'puppeteer-core';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
const h=await b.newPage();
h.on('pageerror',e=>console.log('HOSTERR',e.message.slice(0,150)));
await h.goto('http://localhost:5173/',{waitUntil:'domcontentloaded'});
await h.evaluate(()=>localStorage.setItem('airdeck_authenticated_operator','true'));
await h.goto('http://localhost:5173/console/room/new',{waitUntil:'domcontentloaded'});await sleep(3000);
const code=await h.evaluate(()=>location.pathname.split('/').pop());
console.log('room code',code);
const f=await b.newPage();await f.setViewport({width:390,height:800});
const logs=[];f.on('console',m=>logs.push(m.text().slice(0,150)));
await f.goto('http://localhost:8099/',{waitUntil:'load'});await sleep(5000);
await f.mouse.click(195,315);await sleep(500);
await f.keyboard.type(code.toLowerCase(),{delay:50});await f.keyboard.press('Enter');
for(let i=0;i<8;i++){await sleep(3000);await f.screenshot({path:`/tmp/tst/ui_${i}.png`});}
await h.bringToFront();
console.log((await h.evaluate(()=>document.body.innerText)).match(/Connected TVs[\s\S]{0,120}/)?.[0].replace(/\n/g,' | '));
console.log(logs.slice(-5));
await b.close();process.exit(0)
