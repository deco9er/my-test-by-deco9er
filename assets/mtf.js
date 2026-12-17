"use strict";

// MTF envelope and RTF record markers documented by Zahar (MIT).
// See THIRD-PARTY.txt in the source archive.
const utf16 = new TextDecoder("utf-16le");
const mtfLimit = 64 * 1024 * 1024;
const invalidMtf = () => Error("Не удалось прочитать структуру этого файла MyTestX 10.2.");

function bytes64(bytes) {
    const chunks = [];
    for (let i=0; i<bytes.length; i+=8192) {
        chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
    }
    return btoa(chunks.join(""));
}

function hexBytes(hex) {
    const result = new Uint8Array(hex.length/2);
    for (let i=0; i<result.length; i++) result[i]=parseInt(hex.slice(i*2,i*2+2),16);
    return result;
}

function sourceImage(bytes) {
    if (bytes[0]===137 && bytes[1]===80 && bytes[2]===78 && bytes[3]===71) {
        return "data:image/png;base64,"+bytes64(bytes);
    }
    if (bytes[0]===255 && bytes[1]===216) return "data:image/jpeg;base64,"+bytes64(bytes);
    if (bytes[0]===71 && bytes[1]===73 && bytes[2]===70) return "data:image/gif;base64,"+bytes64(bytes);
    return imageData(bytes);
}

function rtfImage(kind, data) {
    let b;
    if (kind==="objdata") {
        const hex = data.replace(/\s/g,"");
        if (!/^[\da-f]+$/i.test(hex) || hex.length%2) return null;
        b=hexBytes(hex);
        for (let i=0;i<b.length-54;i++) {
            if (b[i]===66 && b[i+1]===77) {
                const picture=sourceImage(b.subarray(i));
                if (picture) return picture;
            }
        }
        return null;
    }
    const hex=data.replace(/\\[a-z]+-?\d* ?/gi,"").replace(/\s/g,"");
    if (!/^[\da-f]+$/i.test(hex) || hex.length%2) return null;
    return sourceImage(hexBytes(hex));
}

const symbolGlyphs = new Map([
    ...Array.from("ABGDEZHQIKLMNXOPRSTUFCYW", (letter,i)=>[letter,"ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ"[i]]),
    ...Array.from("abgdezhqiklmnxoprstufcyw", (letter,i)=>[letter,"αβγδεζηθικλμνξοπρστυφχψω"[i]]),
    ["J","ϑ"],["j","ϕ"],["V","ς"],["v","ϖ"],["*","∗"],["-","−"],
    [0xA3,"≤"],[0xAB,"↔"],[0xAC,"←"],[0xAD,"↑"],[0xAE,"→"],[0xAF,"↓"],
    [0xB0,"°"],[0xB1,"±"],[0xB3,"≥"],[0xB4,"×"],[0xB8,"÷"],[0xB9,"≠"],
    [0xBA,"≡"],[0xBB,"≈"],[0xBC,"…"],[0xD6,"√"],[0xDB,"⇔"],[0xDC,"⇐"],
    [0xDD,"⇑"],[0xDE,"⇒"],[0xDF,"⇓"]
]);

function rtfContent(rtf) {
    const parts=[];
    let runs=[];
    const flush=()=>{
        if (!runs.length) return;
        runs[0].text=runs[0].text.trimStart();
        runs.at(-1).text=runs.at(-1).text.trimEnd();
        const text=runs.map(run=>run.text).join("").trim();
        if (text) parts.push(runs.some(run=>run.position) ? {text,runs:runs.filter(run=>run.text)} : {text});
        runs=[];
    };
    const fonts=new Map();
    const symbolFonts=new Set();
    for (const match of rtf.matchAll(/\{\\f(\d+)\b[^{};]*?\\fcharset(\d+)\b([^;{}]*);/g)) {
        const font=Number(match[1]);
        fonts.set(font,Number(match[2]));
        if (Number(match[2])===2 && /\bSymbol\b/i.test(match[3])) symbolFonts.add(font);
    }
    const defaultFont=Number(rtf.match(/\\deff(\d+)/)?.[1] || 0);
    let state={hide:false, uc:1, page:1252, language:0, position:"", font:defaultFont};
    const stack=[];
    let fallback=0;
    const skipDest=new Set(["fonttbl","colortbl","stylesheet","info","object","pict","objdata","filetbl","listtable","listoverridetable","generator"]);
    function readGlyph(value,isByte=false) {
        const charset=fonts.get(state.font);
        if (symbolFonts.has(state.font)) return symbolGlyphs.get(isByte && value<128 ? String.fromCharCode(value) : value)
            ?? (isByte ? String.fromCharCode(value) : value);
        if (!isByte) return value;
        // ANSI font charset 0 inherits the document code page.
        const decoder=charset===204 || state.page===1251 || state.language===1049 ? cp1251 : latin;
        return decoder.decode(Uint8Array.of(value));
    }
    function write(value) {
        if (state.hide) return;
        if (fallback) {fallback--;return;}
        const prior=runs.at(-1);
        if (prior?.position===state.position) prior.text+=value;
        else runs.push({text:value,position:state.position});
    }
    const embedded=[];
    const source=rtf.replace(/\{\\(?:\*\\)?(objdata|pict)\b([^{}]*)\}/gi,(_,kind,data)=>{
        const image=rtfImage(kind.toLowerCase(),data);
        return image ? "\\mtfimage"+(embedded.push(image)-1)+" " : "";
    });
    for (const match of source.matchAll(/\\'([\da-f]{2})|\\([a-z]+)(-?\d+)? ?|\\([^\r\n])|([{}])|([^\\{}\r\n])/gi)) {
        const [, hex, word, num, symbol, brace, letter]=match;
        if (brace==="{") {stack.push(state);state={...state};}
        else if (brace==="}") {state=stack.pop() || state;}
        else if (word==="mtfimage") {flush();parts.push({image:embedded[Number(num)],scan:true});}
        else if (word && skipDest.has(word) || symbol==="*") state.hide=true;
        else if (state.hide) continue;
        else if (hex) write(readGlyph(parseInt(hex,16),true));
        else if (letter) write(readGlyph(letter));
        else if (symbol) write(({"~":" ","_":"‑","-":""})[symbol] ?? symbol);
        else if (word==="u") {
            fallback=0;
            const code=Number(num)&65535;
            const glyph=symbolFonts.has(state.font) && code>=0xf020 && code<=0xf0ff
                ? symbolGlyphs.get(code-0xf000) : undefined;
            write(glyph ?? String.fromCharCode(code));
            fallback=state.uc;
        }
        else if (word==="uc") state.uc=Number(num);
        else if (word==="ansicpg") state.page=Number(num);
        else if (word==="lang") state.language=Number(num);
        else if (word==="f") state.font=Number(num);
        else if (word==="super" || word==="sub") state.position=word;
        else if (word==="up" || word==="dn") state.position=num==="0" ? "" : word==="up" ? "super" : "sub";
        else if (word==="nosupersub" || word==="plain") {
            state.position="";
            if (word==="plain") state.font=defaultFont;
        }
        else if (word==="par" || word==="line") write("\n");
        else if (word==="tab") write("\t");
        else if (word==="emdash" || word==="endash") write(word==="emdash" ? "—" : "–");
    }
    flush();
    return parts;
}
const latin=new TextDecoder("windows-1252");


async function unpackMtf(file) {
    if (!globalThis.DecompressionStream) {
        throw Error("Для чтения MTF обновите Android System WebView.");
    }
    if (file.size < 36 || file.size > 16*1024*1024) throw invalidMtf();
    const raw=new Uint8Array(await file.arrayBuffer());
    let state=0x0101;
    for (let i=0;i<raw.length;i++) {
        const key=state&255;
        raw[i]^=key;
        state=(((raw[i]+key)&255)*0x6ca9+0xce1c)&65535;
    }
    if (utf16.decode(raw.subarray(0,14))!=="MyTestX") {
        throw Error("Формат неизвестен или для открытия теста нужен пароль.");
    }
    const versionLength=new DataView(raw.buffer).getUint32(14,true);
    const start=18+versionLength*2;
    if (versionLength>64 || start+2>=raw.length ||
        !/^10\.2\.0\.[0-3](?: ToNewVersion\.exe)?$/.test(utf16.decode(raw.subarray(18,start)))) {
        throw Error("Поддерживаются совместимые файлы MyTestX 10.2.");
    }

    const stream=new Blob([raw.subarray(start)]).stream().pipeThrough(new DecompressionStream("deflate"));
    const reader=stream.getReader();
    const chunks=[];
    let total=0;
    try {
        for (;;) {
            const {done,value}=await reader.read();
            if (done) break;
            total+=value.length;
            if (total>mtfLimit) throw invalidMtf();
            chunks.push(value);
        }
    } finally {await reader.cancel();}
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

function parseMtf(body, filename) {
    const view=new DataView(body.buffer,body.byteOffset,body.byteLength);
    const u32=(offset)=>offset>=0 && offset+4<=body.length ? view.getUint32(offset,true) : -1;
    function stringAt(offset, max=16384) {
        const chars=u32(offset);
        const end=offset+4+chars*2;
        if (chars<0 || chars>max || end>body.length) throw invalidMtf();
        return {value:utf16.decode(body.subarray(offset+4,end)),end};
    }
    function find(pattern, start=0, stop=body.length) {
        if (start<0) return -1;
        for (let i=body.indexOf(pattern[0],start);i>=0 && i+pattern.length<=stop;i=body.indexOf(pattern[0],i+1)) {
            if (pattern.every((byte,j)=>body[i+j]===byte)) return i;
        }
        return -1;
    }
    const asUtf16=(s)=>Array.from(s).flatMap(c=>[c.charCodeAt(0)&255,c.charCodeAt(0)>>8]);
    const title=stringAt(0);
    const author=stringAt(title.end);
    // Recognize the legacy section layout and reject password/metadata layouts
    // outside the subset verified with the stock converter.
    if (u32(author.end)!==0) throw Error("Не удалось подтвердить, что формат защиты теста поддерживается.");
    const email=stringAt(author.end);
    const description=stringAt(email.end,4_000_000);
    const intro=stringAt(description.end,4_000_000);
    const randomQuestions=body[intro.end+5]===1;
    const randomChoices=body[intro.end+6]===1;
    const rtf=asUtf16("{\\rtf1");
    const records=[];
    for (let offset=find(rtf,9);offset>=0;offset=find(rtf,offset+2)) {
        const chars=u32(offset-4), end=offset+chars*2;
        if (chars<6 || chars>4_000_000 || end>body.length) continue;
        records.push({offset,end,role:u32(offset-8),type:body[offset-9]});
        offset=end-2;
    }
    const roots=records.flatMap((record,i)=>record.role===5 ? [i] : []);
    if (!roots.length || roots.length>1000) throw invalidMtf();
    const first=records[roots[0]].offset;
    if (u32(first-13)!==roots.length) throw invalidMtf();
    const groupHeader=find([38,0,0,0,123,0],author.end,first);
    if (groupHeader<0) throw invalidMtf();
    const uid=stringAt(groupHeader,38);
    if (!/^\{[\da-f-]{36}\}$/i.test(uid.value)) throw invalidMtf();
    const groups=[];
    let cursor=uid.end;
    const count=u32(cursor);
    if (count<1 || count>128) throw invalidMtf();
    cursor+=4;
    for (let i=0;i<count;i++) {
        const id=u32(cursor);
        const name=stringAt(cursor+4);
        const description=stringAt(name.end);
        const limit=u32(description.end);
        if (id<0 || limit<0 || description.end+5>first) throw invalidMtf();
        groups.push({id,name:name.value, description:description.value, limit,
            limited:body[description.end+4]===1});
        cursor=description.end+5;
    }
    if (first-cursor!==39) throw invalidMtf();
    const useLimits=body[cursor]===1;

    const gradeEnd=groupHeader-17;
    let grades;
    for (let begin=Math.max(author.end,gradeEnd-32768);begin+28<=gradeEnd;begin++) {
        const levels=u32(begin);
        if (levels<2 || levels>100 || u32(begin+4)!==1) continue;
        const table=[];
        let at=begin+4;
        for (let level=1;level<=levels && at+12<=gradeEnd;level++) {
            if (u32(at)!==level || u32(at+4)>100000 || u32(at+8)>256) break;
            const label=stringAt(at+8,256);
            table.push({value:level,min:u32(at+4),label:label.value});
            at=label.end;
        }
        if (table.length===levels && at===gradeEnd) {
            grades=table;
            break;
        }
    }
    if (!grades) throw Error("����� ���������� ����� MTF ���� �� ��������������.");
    const percentage=body[gradeEnd]===1;
    const content=(record)=>rtfContent(utf16.decode(body.subarray(record.offset,record.end)));
    const questions=roots.map((start,i)=>{
        const next=roots[i+1] ?? records.length;
        const item=records[start], end=records[next]?.offset ?? body.length;
        const question=content(item);
        const imageName=stringAt(item.end+16,260);
        if (imageName.value) {
            const pattern=asUtf16(imageName.value);
            let image;
            for (let offset=find(pattern,records.at(-1).end);offset>=0;offset=find(pattern,offset+pattern.length)) {
                const p=offset+pattern.length, length=u32(p);
                if (length<1 || p+4+length>body.length) continue;
                image=sourceImage(body.subarray(p+4,p+4+length));
                if (image) break;
            }
            if (!image) throw Error("Формат одной из иллюстраций пока не поддерживается.");
            question.push({image});
        }
        const points=u32(imageName.end+4);
        const group=groups.find(g=>g.id===u32(imageName.end+28));
        if (!group || points<0 || points>10000 || !question.length) throw invalidMtf();
        const base={question,points,group:group.id,allowShuffle:body[imageName.end+32]===1};
        if (item.type===6) {
            const p=imageName.end+33;
            if (p+17>end || body[p]!==1) throw Error("Формат числового ответа пока не поддерживается.");
            const lo=view.getFloat64(p+1,true),hi=view.getFloat64(p+9,true);
            if (!Number.isFinite(lo)||!Number.isFinite(hi)||lo>hi) throw invalidMtf();
            return {...base,range:[lo,hi],values:[lo]};
        }
        const entries=records.slice(start+1,next);
        if (item.type===3) {
            const prompts=entries.map(content);
            if (prompts.length<2 || prompts.length>10 || prompts.some(p=>!p.length)) throw invalidMtf();
            return {...base,prompts,key:prompts.map((_,j)=>j),order:true};
        }
        if (item.type===4) {
            const split=entries.findIndex((entry,j)=>j>0 && entry.role===10);
            if (split<1 || split>10 || entries.length-split>10) throw invalidMtf();
            const prompts=entries.slice(0,split).map(content);
            const targets=entries.slice(split).map(content);
            const tail=entries[split-1].end, marker=tail+4*(10-split);
            const key=prompts.map((_,j)=>u32(marker+4+j*4)-1);
            if (u32(marker)!==10 || key.some(j=>j<0 || j>=targets.length) ||
                [...prompts,...targets].some(part=>!part.length)) throw invalidMtf();
            return {...base,prompts,targets,key};
        }
        if (item.type!==1 && item.type!==2) throw Error("��� ������� MyTestX "+item.type+" ���� �� ��������������.");
        if (entries.length<2 || entries.length>10) throw invalidMtf();
        const tail=entries.at(-1).end;
        const marker=tail+4*(10-entries.length);
        if (marker+4+entries.length*4>end || u32(marker)!==10) throw invalidMtf();
        const flags=entries.map((_,j)=>u32(marker+4+j*4));
        const correctCount=flags.filter(n=>n===1).length;
        if (flags.some(n=>n!==0 && n!==1) || !correctCount || item.type===1 && correctCount!==1) throw invalidMtf();
        const choices=entries.map((entry,j)=>({content:content(entry),correct:flags[j]===1}));
        if (choices.some(choice=>!choice.content.length)) throw invalidMtf();
        return {...base,choices,multiple:item.type===2};
    });
    return {title:title.value.trim() || filename.replace(/\.mtf$/i,""),questions,groups,grades,percentage,useLimits,randomQuestions,randomChoices};
}

async function readMtf(file) {
    return parseMtf(await unpackMtf(file),file.name);
}
