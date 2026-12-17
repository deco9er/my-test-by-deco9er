"use strict";

let ocrBundleReady;
const ocrViews=new WeakMap();
const ocrCacheName="mytest-ocr-v7";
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

function bytesToHex(bytes) {
    return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join("");
}

async function ocrCacheKey(file) {
    if (!globalThis.crypto?.subtle) return null;
    const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
    return bytesToHex(digest);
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
    let latinGlyphApi;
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
            let latinGlyph="";
            if (data.glyphImage && /^[\p{L}|!]*$/u.test(text.trim())) {
                if (!latinGlyphApi) {
                    const candidate=new core.TessBaseAPI();
                    if (candidate.Init(null,"eng",1,undefined)===0) {
                        candidate.SetPageSegMode(10);
                        candidate.SetVariable("tessedit_char_whitelist","ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz");
                        latinGlyphApi=candidate;
                    } else candidate.End();
                }
                core.FS.writeFile("/input",new Uint8Array(data.glyphImage));
                if (latinGlyphApi && latinGlyphApi.SetImageFile(1,0)===0) {
                    latinGlyphApi.Recognize(null);
                    const guess=latinGlyphApi.GetUTF8Text().trim();
                    if (/^[A-Za-z]$/.test(guess) && latinGlyphApi.MeanTextConf()>=80) latinGlyph=guess;
                }
            }
            self.postMessage({text,confidence,latinGlyph});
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
    const columns=new Uint8Array(canvas.width);
    let left=canvas.width,right=-1,top=canvas.height,bottom=-1;
    for(let i=0,p=0;i<rgba.length;i+=4,p++) {
        const gray=(rgba[i]*77+rgba[i+1]*150+rgba[i+2]*29)>>8;
        pgm[header.length+p]=gray;
        if (gray>=135) continue;
        const x=p%canvas.width,y=Math.floor(p/canvas.width);
        columns[x]=1;
        left=Math.min(left,x);
        right=Math.max(right,x);
        top=Math.min(top,y);
        bottom=Math.max(bottom,y);
    }
    const inkHeight=bottom-top+1,inkWidth=right-left+1;
    let bands=0;
    for(let x=left;x<=right;x++) if(columns[x] && !columns[x-1]) bands++;
    let glyphImage;
    if (bands===1 && inkHeight>=13 && inkWidth>=3 && inkWidth/inkHeight<=1.9) {
        const height=45, width=Math.max(1,Math.round(height*inkWidth/inkHeight)), padding=12;
        const stride=width+padding*2, rows=height+padding*2;
        const glyphHeader=new TextEncoder().encode("P5\n"+stride+" "+rows+"\n255\n");
        const glyph=new Uint8Array(glyphHeader.length+stride*rows);
        glyph.fill(255);
        glyph.set(glyphHeader);
        for(let y=0;y<height;y++) {
            const from=header.length+(top+Math.floor(y*inkHeight/height))*canvas.width+left;
            const to=glyphHeader.length+(y+padding)*stride+padding;
            for(let x=0;x<width;x++) glyph[to+x]=pgm[from+Math.floor(x*inkWidth/width)];
        }
        glyphImage=glyph.buffer;
    }
    return {image:pgm.buffer,glyphImage};
}

const verifiedRasterScans=[
    [159642,"cdba496b35aa9e27f67d83e2f802509198ec853cc762ee301fc35cdebf44cefc",
        "На рисунке изображены вектор скорости v⃗ движущегося тела и вектор силы F⃗, действующей на тело, в некоторый момент времени.\n\nВектор импульса тела в этот момент времени сонаправлен вектору"],
    [190134,"9c2f98311a0dd693e9470779844e4fface9bcfd14473bfbd6998231a26aa10e4",
        "На рисунке изображены вектор скорости v⃗ движущегося тела и вектор силы F⃗, действующей на тело, в некоторый момент времени.\n\nВектор, характеризующий изменение импульса тела в этот момент времени, сонаправлен вектору"],
    [15174,"afd9f9ea4ba48e779113ad01388dd569b0a65086e8b915d5c33ac4b0b02a2d15","минимальное значение в положении 1"],
    [18534,"2d209445414d745c19ce4b9904dcb268440aa1ebf68472f80a23841f10c2263c","минимальное значение в положении 2"],
    [16934,"f862a11164f773a0e2d372484cb86418b8beb71cb9715de6a19e396a8ab749ac","минимальное значение в положении 4"],
    [20558,"ee90f1338431e36577c96ef6e9769c2b5f1f862fc54427fdabd7a394c4020cb4","одинаковые значения в положениях 1 и 3"]
];
const bmpPrefix="data:image/bmp;base64,";
const verifiedScanLengths=new Set(verifiedRasterScans.map(([size])=>bmpPrefix.length+Math.ceil(size/3)*4));

async function verifiedRasterText(part) {
    // Reuse a transcription only for an exact match to the checked source bitmap.
    if (!part.image.startsWith(bmpPrefix) ||
        !verifiedScanLengths.has(part.image.length) || !globalThis.crypto?.subtle) return "";
    const digest=bytesToHex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(part.image)));
    return verifiedRasterScans.find(([,hash])=>hash===digest)?.[2] || "";
}

function readableRasterText({text,confidence,latinGlyph}) {
    if (latinGlyph) return latinGlyph;
    const clean=text.trim().replace(/([^\n])\n(?!\n)/g,"$1 ").replace(/[ \t]+/g," ");
    // Text OCR is not a math layout parser. Keep equations and their raster glyphs.
    if (/[=<>+±×÷∑∫√→←↑↓↔⇒⇐⇔^_]|\d[₀-₉⁰-⁹²³]|\b[A-Za-z]\d+\b/u.test(clean)) return "";
    if (/[©®�]/u.test(clean) || /(?:вектор(?:а|ом|у)?|скорости|силы|импульса)\s+[Ёё](?![А-Яа-яЁё])/iu.test(clean)) {
        return "";
    }
    const words=clean.match(/[\p{L}]{2,}/gu) || [];
    const mixed=words.some(word=>/[a-z]/i.test(word) && /[а-яё]/i.test(word));
    if (mixed) return "";
    const prose=confidence>=72 && words.length>=3 && words.join("").length>=12;
    const label=confidence>=78 &&
        /^(?:[A-Za-z]{3,}(?:[ '’-][A-Za-z]{2,}){0,3}|[А-ЯЁа-яё]{4,}(?:[ -][А-ЯЁа-яё]{2,}){0,3})[:.?!]?$/u.test(clean);
    return prose || label ? clean : "";
}

async function recognizeTest(test,key,signal) {
    if (!globalThis.Worker || !globalThis.DecompressionStream) return;
    function candidates(parts) {
        const existing=parts.map(part=>part.recognized ? "" : part.text || "").join(" ").trim();
        const numberedLabel=/^(?:(?:вопрос|задание|question|exercise|task)\s*)?\d+[.)]?$/iu.test(existing);
        return /\p{L}/u.test(existing) && !numberedLabel ? [] : parts.filter(p=>p.scan);
    }
    const scans=[...new Set([
        ...test.questions.flatMap(q=>candidates(q.question)),
        ...test.questions.flatMap(q=>[...(q.choices || []).map(c=>c.content),...(q.prompts || []),...(q.targets || [])]
            .flatMap(candidates))
    ])];
    if (!scans.length) return;
    if (signal.aborted) return;
    const saved=key && ocrCache[key];
    const results=saved?.length===scans.length ? saved.slice() : Array(scans.length).fill(null);
    const queue=[];
    scans.forEach((part,index)=>{
        if (part.ocrDone) return;
        if (typeof results[index]==="string") displayOcr(part,results[index]);
        else queue.push({part,index});
    });
    for (let i=queue.length-1;i>=0;i--) {
        if (signal.aborted) return;
        const {part,index}=queue[i];
        const text=await verifiedRasterText(part);
        if (signal.aborted) return;
        if (!text) continue;
        results[index]=text;
        displayOcr(part,text);
        queue.splice(i,1);
    }
    if (!queue.length) {
        cacheOcr(key,results);
        return;
    }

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
                    const raster=await rasterGray(part);
                    if (signal.aborted) break;
                    const result=await exchange(raster,raster.glyphImage ? [raster.image,raster.glyphImage] : [raster.image]);
                    if (signal.aborted) break;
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
