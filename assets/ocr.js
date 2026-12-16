"use strict";

let ocrBundleReady;
const ocrViews=new WeakMap();
const ocrCacheName="mytest-ocr-v4";
let ocrCache={};
try {ocrCache=JSON.parse(localStorage.getItem(ocrCacheName) || "{}") || {};} catch {}

function localScript(name) {
    return new Promise((resolve,reject)=>{
        const script=document.createElement("script");
        script.src=name;
        script.onload=resolve;
        script.onerror=()=>{script.remove();reject(Error("Не удалось загрузить распознавание."));};
        document.head.append(script);
    });
}

function loadOcrBundle() {
    if (!ocrBundleReady) {
        const simd=WebAssembly.validate(new Uint8Array([
            0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11
        ]));
        ocrBundleReady=Promise.all([localScript("ocr-data.js"),localScript(simd ? "ocr-simd.js" : "ocr-legacy.js")])
            .then(()=>({core:window.ocrCore,models:window.ocrModels}))
            .catch(error=>{ocrBundleReady=null;throw error;});
    }
    return ocrBundleReady;
}

function cacheOcr(key,values) {
    if (!key) return;
    const previous=ocrCache[key];
    delete ocrCache[key];
    ocrCache[key]=values.map((value,i)=>value ?? previous?.[i] ?? null);
    for (const old of Object.keys(ocrCache).slice(0,-12)) delete ocrCache[old];
    try {localStorage.setItem(ocrCacheName,JSON.stringify(ocrCache));} catch {}
}

async function ocrCacheKey(file) {
    if (!globalThis.crypto?.subtle) return null;
    const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
    return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}

function displayOcr(part,text) {
    if (text) {
        part.text=text;
        part.recognized=true;
        ocrViews.get(part)?.forEach(({element,refresh})=>{if(element.isConnected) refresh();});
    }
    part.ocrDone=true;
    ocrViews.delete(part);
}

function ocrPriority(part) {
    let rank=0;
    for(const {element} of ocrViews.get(part) || []) {
        if (!element.isConnected) continue;
        const area=element.getBoundingClientRect();
        rank=Math.max(rank,area.top<window.innerHeight && area.bottom>=0 ? 2 : 1);
    }
    return rank;
}

function ocrWorker() {
    let core;
    let api;
    self.onmessage=async ({data})=>{
        try {
            if (data.models) {
                core=await TesseractCore();
                for (const [lang,base64] of Object.entries(data.models)) {
                    const compressed=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
                    const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
                    core.FS.writeFile("/"+lang+".traineddata",new Uint8Array(await new Response(stream).arrayBuffer()));
                }
                api=new core.TessBaseAPI();
                if (api.Init(null,"rus+eng",1,undefined)!==0) throw Error("Нет модели распознавания.");
                api.SetPageSegMode(6);
                self.postMessage({ready:true});
                return;
            }
            core.FS.writeFile("/input",new Uint8Array(data.image));
            if (api.SetImageFile(1,0)===1) throw Error("Не удалось прочитать изображение.");
            api.Recognize(null);
            const text=api.GetUTF8Text(), confidence=api.MeanTextConf();
            self.postMessage({text,confidence});
        } catch(error) {
            self.postMessage({error:error.message});
        }
    };
}

async function rasterGray(part) {
    const image=new Image();
    image.src=part.image;
    await image.decode();
    const scale=Math.min(image.height<55 ? 2.4 : 1.75,1080/Math.max(image.width,image.height));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(image.width*scale));
    canvas.height=Math.max(1,Math.round(image.height*scale));
    const context=canvas.getContext("2d",{alpha:false,willReadFrequently:true});
    context.fillStyle="#fff";
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    const rgba=context.getImageData(0,0,canvas.width,canvas.height).data;
    const header=new TextEncoder().encode("P5\n"+canvas.width+" "+canvas.height+"\n255\n");
    const pgm=new Uint8Array(header.length+rgba.length/4);
    pgm.set(header);
    for(let i=0,p=header.length;i<rgba.length;i+=4,p++) {
        pgm[p]=(rgba[i]*77+rgba[i+1]*150+rgba[i+2]*29)>>8;
    }
    return pgm.buffer;
}

function readableRasterText({text,confidence}) {
    const clean=text.trim().replace(/([^\n])\n(?!\n)/g,"$1 ").replace(/[ \t]+/g," ");
    // Text OCR is not a math layout parser. Keep equations and their raster glyphs.
    if (/[=<>+±×÷∑∫√→←↑↓↔⇒⇐⇔^_]|\d[₀-₉⁰-⁹²³]|\b[A-Za-z]\d+\b/u.test(clean)) return "";
    const words=clean.match(/[\p{L}]{2,}/gu) || [];
    const mixed=words.some(word=>/[a-z]/i.test(word) && /[а-яё]/i.test(word));
    if (mixed) return "";
    const prose=confidence>=72 && words.length>=3 && words.join("").length>=12;
    const label=confidence>=78 &&
        /^(?:[A-Za-z]{3,}(?:[ '’-][A-Za-z]{2,}){0,3}|[А-ЯЁа-яё]{4,}(?:[ -][А-ЯЁа-яё]{2,}){0,3})[:.?!]?$/u.test(clean);
    return prose || label ? clean : "";
}

async function recognizeTest(test,file,signal) {
    if (!globalThis.Worker || !globalThis.DecompressionStream) return;
    function candidates(parts) {
        const existing=parts.map(part=>part.text || "").join(" ").trim();
        const numberedLabel=/^(?:(?:вопрос|задание|question|exercise|task)\s*)?\d+[.)]?$/iu.test(existing);
        return /\p{L}/u.test(existing) && !numberedLabel ? [] : parts.filter(p=>p.scan);
    }
    const scans=[...new Set([
        ...test.questions.flatMap(q=>candidates(q.question)),
        ...test.questions.flatMap(q=>[...(q.choices || []).map(c=>c.content),...(q.prompts || []),...(q.targets || [])]
            .flatMap(candidates))
    ])];
    if (!scans.length) return;
    const key=await ocrCacheKey(file).catch(()=>null);
    if (signal.aborted) return;
    const saved=key && ocrCache[key];
    const results=saved?.length===scans.length ? saved.slice() : Array(scans.length).fill(null);
    const queue=[];
    scans.forEach((part,index)=>{
        if (typeof results[index]==="string") displayOcr(part,results[index]);
        else queue.push({part,index});
    });
    if (!queue.length) return;

    const bundle=await loadOcrBundle();
    if (signal.aborted) return;
    const source=URL.createObjectURL(new Blob([bundle.core,"\n("+ocrWorker.toString()+")();"],{type:"text/javascript"}));
    function nextScan() {
        let best=0;
        for(let i=0;i<queue.length;i++) {
            if (ocrPriority(queue[i].part)===2) {best=i;break;}
        }
        return queue.splice(best,1)[0];
    }
    async function runWorker() {
        const worker=new Worker(source);
        function exchange(data,transfer=[]) {
            return new Promise((resolve,reject)=>{
                const cancel=()=>{reject(signal.reason);cleanup();};
                const cleanup=()=>{clearTimeout(timeout);signal.removeEventListener("abort",cancel);};
                const timeout=setTimeout(()=>{cleanup();reject(Error("Время распознавания истекло."));},20000);
                signal.addEventListener("abort",cancel,{once:true});
                worker.onmessage=({data:reply})=>{
                    cleanup();
                    if (reply.error) reject(Error(reply.error));
                    else resolve(reply);
                };
                worker.onerror=({message})=>{cleanup();reject(Error(message));};
                worker.postMessage(data,transfer);
            });
        }
        try {
            await exchange({models:bundle.models});
            while (!signal.aborted && queue.length) {
                const {part,index}=nextScan();
                try {
                    const image=await rasterGray(part);
                    if (signal.aborted) break;
                    const result=await exchange({image},[image]);
                    results[index]=readableRasterText(result);
                    displayOcr(part,results[index]);
                } catch {
                    if (signal.aborted) break;
                }
            }
        } finally {worker.terminate();}
    }
    try {
        const count=queue.length>=8 && navigator.hardwareConcurrency>=6 && (navigator.deviceMemory ?? 4)>=4 ? 2 : 1;
        await Promise.allSettled(Array.from({length:count},runWorker));
    } finally {
        cacheOcr(key,results);
        URL.revokeObjectURL(source);
    }
}
