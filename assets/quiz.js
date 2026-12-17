"use strict";

const app = document.querySelector("#app");
const dialog = document.querySelector("#zoom");

const cp1251 = new TextDecoder("windows-1251", {ignoreBOM:true});
const byteFor = new Map(Array.from({length:256}, (_, b) =>
    [cp1251.decode(Uint8Array.of(b)), b]));
byteFor.set("\u0098", 152);

function add(parent, tag, text, cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
}

function button(parent, text, action, cls) {
    const node = add(parent, "button", text, cls);
    node.type = "button";
    node.onclick = action;
    return node;
}

function text(node, selector) {
    return node.querySelector(selector)?.textContent.trim() || "";
}

function imageData(bytes) {
    if (bytes.length < 54 || bytes[0] !== 66 || bytes[1] !== 77) return null;
    const header = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const size = header.getUint32(2, true);
    const w = header.getInt32(18, true);
    const h = Math.abs(header.getInt32(22, true));
    if (size > bytes.length || size < 54 || w < 1 || h < 1 || w*h > 16000000) return null;
    return "data:image/bmp;base64," + bytes64(bytes.subarray(0,size));
}

function decode64(input) {
    return Uint8Array.from(atob(input), ch => ch.charCodeAt(0));
}

function separateImage(encoded) {
    if (!encoded) return null;
    const bytes = decode64(encoded);
    const decoded = new TextDecoder("utf-8", {fatal:true});
    const direct = imageData(bytes);
    if (direct) return direct;
    try {
        return imageData(Uint8Array.from(decoded.decode(bytes), ch => byteFor.get(ch) ?? 0));
    } catch {
        return null;
    }
}

function richContent(node) {
    if (!node) return [];
    const rtf = text(node, "RTF");
    if (rtf) {
        const parts = rtfContent(rtf);
        if (parts.length) return parts;
    }
    const plain = text(node, "PlainText") || text(node, "PlainText2");
    const formatted = text(node, "FormattedText");
    const content = plain ? [{text:plain}] : [];
    if (!formatted) return content;

    const rvf = atob(formatted).split(/\r?\n/);
    for (let i=0; i<rvf.length; i++) {
        if (rvf[i] !== "TBitmap") continue;
        const line = rvf[i+1]?.startsWith("height=") ? rvf[i+2] : rvf[i+1];
        if (!line || !/^424D[0-9A-F]+$/i.test(line) || line.length%2) continue;
        const image = imageData(Uint8Array.from(line.match(/../g), hex => parseInt(hex,16)));
        if (image) content.push({image,scan:true});
    }
    return content;
}

function readTest(xml, fallbackTitle) {
    if (/<!DOCTYPE/i.test(xml)) throw Error("XML с DTD не поддерживается.");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.documentElement.tagName !== "MyTestX" || doc.querySelector("parsererror")) {
        throw Error("Выберите XML, экспортированный из MyTest.");
    }
    const source = [...doc.querySelectorAll("Tasks > Task")];
    const groupNodes = [...doc.querySelectorAll("Groups > Group")];
    const groups = groupNodes.map((g,id) => ({id, name:text(g,":scope > Title"),
        description:text(g,":scope > Description > PlainText"),
        limit:Number(g.getAttribute("CountLimit") ?? 0), limited:g.hasAttribute("CountLimit")}));
    const grades = [...doc.querySelectorAll("MarkLevel > Level")].map(node =>
        ({value:Number(node.getAttribute("Mark")),min:Number(node.textContent),label:node.getAttribute("Title")}));
    const percentage = doc.querySelector("MarkLevel")?.getAttribute("Mode") !== "Sum";
    const partial = text(doc,"TestOptions > Mark100True").toLowerCase() === "false";
    const useLimits = text(doc,"OptionsGroups > IsUseGroupLimit").toLowerCase() === "true";
    const randomQuestions=text(doc,"TestOptions > IsOrderTaskRandom").toLowerCase()==="true";
    const randomChoices=text(doc,"TestOptions > IsOrderVariantRandom").toLowerCase()==="true";
    const questions = source.map(task => {
        const points = Number(task.getAttribute("Score") ?? 1);
        const group = groupNodes.indexOf(task.closest("Group"));
        if (!Number.isFinite(points) || points<0) throw Error("Некорректная балльность задания.");
        const metadata = {points,group,allowShuffle:text(task,"Options > IsAllowRandom").toLowerCase()!=="false"};
        const type = task.getAttribute("Type");
        const question = richContent(task.querySelector("QuestionText"));
        const image = separateImage(text(task, "QuestionImage"));
        if (image) question.push({image});
        if (!question.length) throw Error("В одном из заданий не удалось прочитать условие.");

        if (type === "TYPE_TASK_ENTER_NUM") {
            const values = [...task.querySelectorAll("InputNum > Value")]
                .map(item => item.textContent.trim()).filter(Boolean).map(numberFrom);
            if (!values.length || values.some(v => !Number.isFinite(v))) {
                throw Error("В одном из заданий не удалось прочитать числовой ответ.");
            }
            return {question, values, ...metadata};
        }

        if (type==="TYPE_TASK_CHOICE_COLLATION" || type==="TYPE_TASK_CHOICE_ORDER") {
            const rows=[...task.querySelectorAll("Variants > VariantText")];
            const prompts=rows.map(richContent);
            const targets=[...task.querySelectorAll("Variants2 > VariantText")].map(richContent);
            const order=type==="TYPE_TASK_CHOICE_ORDER";
            const key=rows.map((n,j)=>Number(n.getAttribute("CorrectAnswer") || (j+1))-1);
            if (!prompts.length || key.some(n=>!Number.isInteger(n) || n<0 || n>=(order ? prompts.length : targets.length)) ||
                [...prompts,...targets].some(part=>!part.length)) throw Error("Не удалось прочитать пары или порядок.");
            return {question,prompts,targets,key,order,...metadata};
        }
        const kinds = ["TYPE_TASK_CHOICE_SINGLE","TYPE_TASK_CHOICE_MULTI","TYPE_TASK_CHOICE_MULTIPLE"];
        if (!kinds.includes(type)) throw Error("Этот тип задания пока не поддерживается: " + type);
        const choices = [...task.querySelectorAll("Variants > VariantText")].map(node => ({
            content:richContent(node),
            correct:node.getAttribute("CorrectAnswer")?.toLowerCase() === "true"
        }));
        if (choices.length < 2 || choices.some(c => !c.content.length) ||
            !choices.some(c => c.correct) ||
            (type === kinds[0] && choices.filter(c => c.correct).length !== 1)) {
            throw Error("В одном из заданий не удалось прочитать варианты или ключ.");
        }
        return {question, choices, multiple:type !== kinds[0], ...metadata};
    });
    if (!questions.length) throw Error("В XML не найдено заданий.");
    return {description:text(doc,"TestOptions > Description > PlainText"),title:text(doc,"TestOptions > Title") || fallbackTitle.replace(/(?:_new)?\.xml$/i,""), questions, groups, grades, percentage, partial, useLimits, randomQuestions, randomChoices};
}

function shuffled(items) {
    const copy=items.slice();
    for(let i=copy.length-1;i>0;i--) {
        const j=Math.floor(Math.random()*(i+1));
        [copy[i],copy[j]]=[copy[j],copy[i]];
    }
    return copy;
}

let shuffleAnswers=false;
try {shuffleAnswers=localStorage.getItem("mytest-shuffle")==="true";} catch {}

function prepareAttempt(test, forceShuffle) {
    const excluded=new Set();
    if (test.useLimits) for (const group of test.groups) {
        if (!group.limited) continue;
        const items=test.questions.filter(q=>q.group===group.id);
        for (const question of shuffled(items).slice(Math.max(0,group.limit))) excluded.add(question);
    }
    const questions=test.questions.filter(question=>!excluded.has(question));
    const sorted=forceShuffle || test.randomQuestions ? shuffled(questions) : questions;
    return sorted.map(q=>{
        if (!(forceShuffle || test.randomChoices) || q.allowShuffle===false) return q;
        if (q.order) {
            const orderMap=shuffled(q.prompts.map((_,j)=>j));
            if (orderMap.length>1 && orderMap.every((original,j)=>q.key[original]===j)) {
                orderMap.push(orderMap.shift());
            }
            return {...q,orderMap};
        }
        if (q.prompts && q.targets) {
            const left=shuffled(q.prompts.map((_,j)=>j));
            const right=shuffled(q.targets.map((_,j)=>j));
            if (right.length>1 && left.every((original,j)=>right.indexOf(q.key[original])===j)) {
                right.push(right.shift());
            }
            const key=left.map(original=>right.indexOf(q.key[original]));
            return {...q,prompts:left.map(j=>q.prompts[j]),targets:right.map(j=>q.targets[j]),key};
        }
        return q.choices ? {...q,choices:shuffled(q.choices)} : q;
    });
}

let currentAttempt=null;
let flushProgress=null;
let storageFailed=false;
const initialAttempt=savedTest.load().then(saved=>{currentAttempt=saved;}).catch(()=>{storageFailed=true;});

function storeProgress(answers,index) {
    if (!currentAttempt) return Promise.resolve();
    const snapshot=answers.map(a=>Array.isArray(a) ? a.slice() : a);
    currentAttempt.answers=snapshot;
    currentAttempt.index=index;
    return savedTest.save(snapshot,index).catch(()=>{storageFailed=true;});
}

window.persistActiveProgress=()=>flushProgress?.();

async function startTest(test,exitTo=showLibrary) {
    await initialAttempt;
    const questions=prepareAttempt(test,shuffleAnswers);
    if (!questions.length) {
        add(app,"p","В выбранных группах нет заданий.","alert");
        return;
    }
    const start=async ()=>{
        if (startingAttempt) return;
        startingAttempt=true;
        const prepared={...test,questions,original:test,attemptId:globalThis.crypto?.randomUUID?.() || String(Date.now())};
        currentAttempt={test:prepared,answers:[],index:0};
        try {await savedTest.begin(prepared);storageFailed=false;}
        catch {storageFailed=true;}
        finally {startingAttempt=false;}
        queueOcr(test);
        showQuestion({...prepared,exitTo},[],0);
    };
    if (currentAttempt) {
        confirmAction("Начать новый тест?","Новая попытка заменит сохранённый прогресс.","Начать",start);
    } else await start();
}

const themeMedia=matchMedia("(prefers-color-scheme: dark)");
const appearances=[
    ["Индиго","#4355b9"],["Ирис","#6750a4"],["Лагуна","#087a83"],["Шалфей","#567046"],
    ["Янтарь","#b27512"],["Коралл","#b64b4d"],["Сапфир","#3564a7"]
];
let mode="system";
let accent=appearances[0][1];
try {
    const saved=localStorage.getItem("mytest-theme");
    if (["light","dark","system"].includes(saved)) mode=saved;
    const color=localStorage.getItem("mytest-accent");
    if (/^#[0-9a-f]{6}$/i.test(color || "")) accent=color.toLowerCase();
} catch {}

const appearance=document.querySelector("#appearance");
const picker=document.querySelector("#customColor");
for (const [name,color] of appearances) {
    const label=add(document.querySelector("#palettes"),"label",null,"palette");
    const swatch=add(label,"span",null,"swatch");
    swatch.style.setProperty("--sample",color);
    add(label,"span",name);
    const input=add(label,"input");
    input.type="radio";
    input.name="theme-accent";
    input.value=color;
    input.setAttribute("aria-label",name);
    input.onchange=()=>{accent=color;saveAppearance();};
}

function accentHue(hex) {
    const [r,g,b]=hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255);
    const max=Math.max(r,g,b), min=Math.min(r,g,b), delta=max-min;
    if (!delta) return [0,0];
    const sector=max===r ? (g-b)/delta : max===g ? 2+(b-r)/delta : 4+(r-g)/delta;
    const saturation=delta/(1-Math.abs(max+min-1));
    return [(sector*60+360)%360,Math.round(saturation*100)];
}

function applyAppearance() {
    const dark=mode==="dark" || mode==="system" && themeMedia.matches;
    const root=document.documentElement;
    root.dataset.theme=dark ? "dark" : "light";
    const [hue,saturation]=accentHue(accent);
    const chroma=Math.min(62,saturation);
    const neutral=Math.min(15,Math.round(chroma/4));
    const tone=(s,l)=>"hsl("+hue+" "+s+"% "+l+"%)";
    const roles=accent===appearances[0][1] ? Object.fromEntries(Object.entries({

        "primary":["#4355b9","#bac3ff"],"on-primary":["#fff","#14236f"],
        "primary-container":["#e0e5ff","#303e85"],"on-primary-container":["#17246d","#e0e5ff"],
        "surface":["#f8f9ff","#121318"],"surface-container":["#edeef5","#23252f"],
        "on-surface":["#191b23","#e4e5ef"],"muted":["#505465","#bfc2d1"],
        "outline":["#737786","#9094a5"],"error":["#ba1a1a","#ffb4ab"],
        "success":["#246b43","#91d5a8"],"navigation":["#eff0f8","#1c1e27"]
    }).map(([role,colors])=>[role,colors[Number(dark)]])) : {
        "primary":dark ? tone(chroma,79) : tone(chroma,34),
        "on-primary":dark ? tone(chroma,14) : "#ffffff",
        "primary-container":dark ? tone(chroma,25) : tone(chroma,91),
        "on-primary-container":dark ? tone(chroma,94) : tone(chroma,14),
        "surface":tone(neutral,dark ? 9 : 98),
        "surface-container":tone(neutral,dark ? 15 : 94),
        "on-surface":tone(neutral,dark ? 92 : 12),
        "muted":tone(neutral,dark ? 77 : 31),
        "outline":tone(neutral,dark ? 60 : 46),
        "error":dark ? "#ffb4ab" : "#a32219",
        "success":dark ? "#91d5a8" : "#246b43",
        "navigation":tone(neutral,dark ? 12 : 95)
    };
    for (const [name,value] of Object.entries(roles)) root.style.setProperty("--"+name,value);
    appearance.querySelectorAll("input[type=radio]").forEach(input=>{
        input.checked=input.value===(input.name==="theme-mode" ? mode : accent);
    });
    picker.value=accent;
    appearance.querySelector("#themeSummary").textContent={
        system:"Системная тема",light:"Светлая тема",dark:"Тёмная тема"
    }[mode];
    if (window.AndroidUpdates?.theme) {
        const color=document.createElement("canvas").getContext("2d");
        color.fillStyle=roles.surface;
        const surface=color.fillStyle;
        color.fillStyle=roles.navigation;
        window.AndroidUpdates.theme(surface,color.fillStyle,dark);
    }
}

function saveAppearance() {
    try {
        localStorage.setItem("mytest-theme",mode);
        localStorage.setItem("mytest-accent",accent);
    } catch {}
    applyAppearance();
}

appearance.querySelectorAll("[name=theme-mode]").forEach(input=>{
    input.onchange=()=>{mode=input.value;saveAppearance();};
});
picker.oninput=()=>{accent=picker.value;saveAppearance();};

const checkUpdate=document.querySelector("#checkUpdate");
const updateStatus=document.querySelector("#updateStatus");
const downloadUpdate=document.querySelector("#downloadUpdate");

const updateOffer=document.querySelector("#updateOffer");
const offerInstall=document.querySelector("#updateOfferInstall");
const offerStatus=document.querySelector("#updateOfferStatus");
let queuedOffer=null;
let installingUpdate=false;

function presentUpdateOffer() {
    if (startingAttempt || !queuedOffer || (app.dataset.screen!=="home" && app.dataset.screen!=="settings") ||
        importingFiles || document.querySelector("dialog[open]")) return;
    const {version,commit,notes}=queuedOffer;
    queuedOffer=null;
    document.querySelector("#updateOfferVersion").textContent="Версия "+version;
    document.querySelector("#updateOfferCommit").textContent=commit || notes || "Обновление доступно.";
    offerStatus.hidden=true;
    offerInstall.disabled=false;
    updateOffer.showModal();
}

window.onReleaseCheck=(message,available,offer)=>{
    checkUpdate.disabled=false;
    updateStatus.hidden=false;
    updateStatus.textContent=message;
    downloadUpdate.hidden=!available;
    if (offer) {
        queuedOffer=offer;
        presentUpdateOffer();
    } else if (updateOffer.open && installingUpdate) {
        offerStatus.hidden=false;
        offerStatus.textContent=message;
        offerInstall.disabled=!available;
        if (available) installingUpdate=false;
    }
};

checkUpdate.onclick=()=>{
    if (!window.AndroidUpdates) {
        window.open("https://github.com/deco9er/my-test-by-deco9er/releases/latest","_blank","noopener");
        return;
    }
    checkUpdate.disabled=true;
    updateStatus.hidden=false;
    updateStatus.textContent="Проверяю…";
    downloadUpdate.hidden=true;
    window.AndroidUpdates.check(false);
};
downloadUpdate.onclick=()=>window.AndroidUpdates?.download();
document.querySelector("#updateOfferLater").onclick=()=>updateOffer.close();
offerInstall.onclick=()=>{
    installingUpdate=true;
    offerInstall.disabled=true;
    window.AndroidUpdates?.download();
};
updateOffer.addEventListener("close",()=>{installingUpdate=false;});

themeMedia.addEventListener("change",applyAppearance);
applyAppearance();

const leaveDialog=document.querySelector("#leaveAttempt");
let backAction=null;

function screen(name,onBack=null) {
    app.replaceChildren();
    appearance.hidden=true;
    app.dataset.screen=name;
    backAction=onBack;
    flushProgress=null;
    refreshNavigation(name);
    window.scrollTo(0,0);
}

window.onAppBack=()=>{
    const modal=document.querySelector("dialog[open]");
    if (modal) {modal.close();return true;}
    if (!backAction) return false;
    backAction();
    return true;
};

function confirmAction(title,message,caption,action) {
    document.querySelector("#leaveTitle").textContent=title;
    document.querySelector("#leaveMessage").textContent=message;
    const approve=document.querySelector("#leaveConfirm");
    approve.textContent=caption;
    approve.onclick=()=>{
        leaveDialog.close();
        action();
    };
    leaveDialog.showModal();
}
document.querySelector("#leaveCancel").onclick=()=>leaveDialog.close();

const nav=document.querySelector("#mainNav");
const ocrToggle=document.querySelector("#ocrEnabled");
const shuffleToggle=document.querySelector("#shuffleEnabled");
const questionNav=document.querySelector("#questionNav");
const libraryFilters=document.querySelector("#libraryFilters");
let ocrEnabled=true;
try {ocrEnabled=localStorage.getItem("mytest-ocr-enabled")!=="false";} catch {}
let activeOcr;
let importingFiles=false;
let startingAttempt=false;
const icons={
    home:"M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z",
    library:"M4 5h4v15H4z M11 5h4v15h-4z M18 5l3 14",
    history:"M3 12a9 9 0 1 1 2.7 6.4 M3 6v6h6 M12 7v5l3 2",
    settings:"M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M9 3h6l.6 2.4 2 .9 2.3-.7 2 3.5-1.6 1.8v2.2l1.6 1.8-2 3.5-2.3-.7-2 .9L15 21H9l-.6-2.4-2-.9-2.3.7-2-3.5 1.6-1.8v-2.2L2.1 9.1l2-3.5 2.3.7 2-.9z",
    back:"m15 5-7 7 7 7", forward:"m9 5 7 7-7 7",
    grid:"M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
    filter:"M4 6h16M7 12h10m-7 6h4",
    file:"M6 3h8l4 4v14H6z M14 3v5h5 M9 12h6m-6 4h6",
    plus:"M12 5v14M5 12h14"
};

function icon(parent,name) {
    const ns="http://www.w3.org/2000/svg";
    const svg=document.createElementNS(ns,"svg");
    svg.setAttribute("class","ui-icon");
    svg.setAttribute("aria-hidden","true");
    svg.setAttribute("viewBox","0 0 24 24");
    const path=document.createElementNS(ns,"path");
    path.setAttribute("d",icons[name]);
    svg.append(path);
    parent.append(svg);
}

function iconButton(parent,name,label,action) {
    const item=button(parent,null,action,"icon-action");
    item.setAttribute("aria-label",label);
    icon(item,name);
    return item;
}

function topBar(title,onBack) {
    const bar=add(app,"header",null,"top-bar");
    if (onBack) iconButton(bar,"back","Назад",onBack);
    else {
        const mark=add(bar,"img");
        mark.src="mytest.png";
        mark.alt="";
    }
    add(bar,"h1",title);
    return bar;
}

for(const tile of appearance.querySelectorAll("[data-settings-icon]")) icon(tile,tile.dataset.settingsIcon);

for(const [name,label,open] of [
    ["home","Главная",showLibrary],["library","Тесты",showTests],
    ["history","История",showHistory],["settings","Настройки",showSettings]
]) {
    const tab=button(nav,null,()=>{if (app.dataset.screen!==name) open();},"nav-tab");
    tab.dataset.tab=name;
    icon(add(tab,"span",null,"nav-icon"),name);
    add(tab,"span",label);
}

function refreshNavigation(name) {
    const tabs=[...nav.children];
    nav.hidden=!tabs.some(tab=>tab.dataset.tab===name);
    document.body.classList.toggle("with-nav",!nav.hidden);
    for(const tab of tabs) {
        if (tab.dataset.tab===name) tab.setAttribute("aria-current","page");
        else tab.removeAttribute("aria-current");
    }
}

function showSettings() {
    screen("settings",showLibrary);
    topBar("Настройки");
    app.append(appearance);
    appearance.hidden=false;
    ocrToggle.checked=ocrEnabled;
    shuffleToggle.checked=shuffleAnswers;
    presentUpdateOffer();
}

shuffleToggle.onchange=()=>{
    shuffleAnswers=shuffleToggle.checked;
    try {localStorage.setItem("mytest-shuffle",String(shuffleAnswers));} catch {}
};
ocrToggle.onchange=()=>{
    ocrEnabled=ocrToggle.checked;
    if (!ocrEnabled) activeOcr?.abort();
    try {localStorage.setItem("mytest-ocr-enabled",String(ocrEnabled));} catch {}
};

const reportStatus=document.querySelector("#reportStatus");
window.onReportUnavailable=(contact)=>{
    reportStatus.hidden=false;
    reportStatus.textContent="Не удалось открыть приложение. Контакт: "+contact;
};
for(const [channel,selector,url] of [
    ["email","#reportEmail","mailto:deco9er@proton.me?subject=MyTest%20-%20bug%20report"],
    ["telegram","#reportTelegram","https://t.me/predldeco9erbot"]
]) {
    document.querySelector(selector).onclick=()=>{
        reportStatus.hidden=true;
        if (window.AndroidUpdates?.report) window.AndroidUpdates.report(channel);
        else window.open(url,"_blank","noopener");
    };
}

function queueOcr(test) {
    activeOcr?.abort();
    if (!ocrEnabled) return;
    activeOcr=new AbortController();
    recognizeTest(test,test.libraryId,activeOcr.signal).catch(()=>{});
}

function statusLine(parent) {
    const hint=add(parent,"p",null,"status-line muted");
    hint.hidden=true;
    hint.setAttribute("role","status");
    return hint;
}

function showLibrary() {
    screen("home");
    topBar("MyTest");
    const welcome=add(app,"section",null,"welcome");
    add(welcome,"h2","Время учиться!");
    add(welcome,"p","Открой тест или продолжи начатый.","muted");
    const imports=add(app,"section",null,"card import-card");
    add(imports,"h2","Новый тест");
    add(imports,"p","Файлы MTF и XML");
    const hint=statusLine(app);
    fileAction(imports,"Открыть файл",test=>showDetails(test,showLibrary),hint,"import primary");
    const resume=add(app,"section",null,"home-section");
    initialAttempt.then(()=>{
        if (!resume.isConnected || !currentAttempt) return;
        const saved=currentAttempt;
        add(resume,"h2","Продолжить обучение");
        const card=add(resume,"div",null,"card compact-card");
        const count=saved.test.questions.filter((q,i)=>validAnswer(q,saved.answers[i])).length;
        add(card,"strong",saved.test.title);
        add(card,"p",count+" из "+saved.test.questions.length+" заданий · "+
            pointsFormat.format(count/saved.test.questions.length*100)+"%","muted");
        const progress=add(card,"progress");
        progress.max=saved.test.questions.length;
        progress.value=count;
        progress.setAttribute("aria-label","Отвечено заданий");
        button(card,"Продолжить тест",()=>{
            queueOcr(saved.test.original || saved.test);
            showQuestion({...saved.test,exitTo:showLibrary},saved.answers,saved.index);
        },"tonal");
    });
    const recent=add(app,"section",null,"home-section");
    completedTests.read("historyIndex").then(entries=>{
        if (!recent.isConnected || !entries.length) return;
        const entry=entries.at(-1);
        const heading=add(recent,"div",null,"section-heading");
        add(heading,"h2","Последний результат");
        button(heading,"Все",showHistory,"text-action");
        historyRow(recent,entry,showLibrary,"recent-entry");
    }).catch(()=>{});
    const decode=add(app,"div",null,"home-decode");
    fileAction(decode,"Декодировать тест",showDecoded,hint,"import text-action");
    presentUpdateOffer();
}

function showDetails(test,onBack=showLibrary) {
    screen("details",onBack);
    topBar("Детали теста",onBack);
    const card=add(app,"section",null,"card import-card details-card");
    add(card,"h2",test.title);
    add(card,"p",test.questions.length+" заданий"+(test.format ? " · "+test.format : ""));
    const info=add(app,"section",null,"details-info");
    add(info,"h2","Информация о тесте");
    if (test.filename) add(info,"p","Файл: "+test.filename,"muted");
    if (test.description) add(info,"p",test.description);
    add(info,"p","Доступен офлайн","muted");
    const actions=add(app,"footer",null,"details-actions");
    button(actions,"Декодировать тест",()=>showDecoded(test,()=>showDetails(test,onBack)));
    button(actions,"Начать тест",()=>startTest(test,onBack),"primary");
}

const filters={status:"all",format:"all",sort:"recent",query:""};
const libraryStatuses={all:"Все",new:"Новые",active:"В процессе",done:"Пройденные"};

async function showTests() {
    screen("library",showLibrary);
    const bar=topBar("Тесты");
    const openFilters=iconButton(bar,"filter","Фильтры",()=>editFilters());
    openFilters.setAttribute("aria-haspopup","dialog");
    const search=add(app,"input",null,"answer library-search");
    search.type="search";
    search.placeholder="Поиск тестов";
    search.setAttribute("aria-label","Поиск тестов");
    search.value=filters.query;
    const chips=add(app,"div",null,"library-chips");
    const count=add(app,"p","Загружаю тесты…","muted");
    count.setAttribute("aria-live","polite");
    const hint=statusLine(app);
    const list=add(app,"div",null,"library-list");
    const actions=add(app,"footer",null,"library-import");
    fileAction(actions,"＋ Импорт",test=>showDetails(test,showTests),hint,"import tonal");
    let entries=[],history=[];
    const statusOf=entry=>currentAttempt?.test.libraryId===entry.id ? "active"
        : history.some(result=>result.libraryId===entry.id) ? "done" : "new";
    const filtered=(criteria)=>entries.filter(entry=>
        (criteria.status==="all" || statusOf(entry)===criteria.status) &&
        (criteria.format==="all" || entry.format===criteria.format) &&
        entry.title.toLocaleLowerCase("ru").includes(criteria.query.trim().toLocaleLowerCase("ru")));
    const render=()=>{
        for (const chip of chips.children) chip.setAttribute("aria-pressed",String(chip.dataset.status===filters.status));
        list.replaceChildren();
        const matches=filtered(filters).sort((a,b)=>filters.sort==="name"
            ? a.title.localeCompare(b.title,"ru") : b.importedAt-a.importedAt);
        count.textContent="Тестов: "+matches.length;
        if (!matches.length) add(list,"p",entries.length ? "Ничего не найдено." : "Импортируйте файл, чтобы добавить тест в библиотеку.","muted");
        for (const entry of matches) {
            const row=button(list,null,async ()=>{
                if (row.disabled) return;
                row.disabled=true;
                try {
                    const record=await libraryTests.get(entry.id);
                    if (row.isConnected && record) showDetails(record.test,showTests);
                } catch {
                    if (row.isConnected) showFileStatus(hint,"Не удалось открыть сохранённый тест.",true);
                } finally {row.disabled=false;}
            },"library-entry");
            const status=statusOf(entry);
            icon(add(row,"span",null,"tile-icon"),"file");
            const detail=add(row,"span",null,"tile-body");
            add(detail,"strong",entry.title);
            add(detail,"span",entry.count+" заданий · "+entry.format,"muted");
            add(detail,"span",{new:"Новый",active:"В процессе",done:"Пройден"}[status],"library-status "+status);
            icon(row,"forward");
        }
    };
    for(const [key,label] of Object.entries(libraryStatuses)) {
        const chip=button(chips,label,()=>{filters.status=key;render();});
        chip.dataset.status=key;
    }
    search.oninput=()=>{filters.query=search.value;render();};

    function editFilters() {
        libraryFilters.replaceChildren();
        add(libraryFilters,"h2","Фильтры").id="libraryFilterTitle";
        const draft={...filters};
        for(const [key,label,options] of [
            ["format","Формат файла",[["all","Все форматы"],["MTF","MTF"],["XML","XML"]]],
            ["sort","Сортировка",[["recent","Сначала новые"],["name","По названию"]]]
        ]) {
            const group=add(libraryFilters,"fieldset");
            add(group,"legend",label);
            for(const [value,name] of options) {
                const option=add(group,"label",null,"setting-switch");
                const input=add(option,"input");
                input.type="radio";
                input.name="library-"+key;
                input.checked=draft[key]===value;
                input.onchange=()=>{draft[key]=value;apply.textContent="Показать ("+filtered(draft).length+")";};
                add(option,"span",name);
            }
        }
        const controls=add(libraryFilters,"div",null,"actions");
        button(controls,"Сбросить",()=>{
            Object.assign(filters,{format:"all",sort:"recent",status:"all",query:""});
            search.value="";
            libraryFilters.close();
            render();
        });
        const apply=button(controls,"Показать ("+filtered(draft).length+")",()=>{
            Object.assign(filters,draft);
            libraryFilters.close();
            render();
        },"primary");
        libraryFilters.showModal();
    }

    try {
        [entries,history]=await Promise.all([libraryTests.list(),completedTests.read("historyIndex"),initialAttempt]);
        if (list.isConnected) render();
    } catch {
        if (list.isConnected) count.textContent="Библиотека недоступна на этом устройстве.";
    }
}

function showFileStatus(hint,message,error) {
    hint.hidden=false;
    hint.className="status-line "+(error ? "alert" : "muted");
    hint.textContent=message;
}

function fileAction(parent,caption,onOpen,hint,style) {
    const label=add(parent,"label",caption,style);
    const input=add(label,"input");
    input.type="file";
    input.setAttribute("aria-label",caption);
    input.onchange=async ()=>{
        const file=input.files[0];
        input.value="";
        if (!file || importingFiles) return;
        importingFiles=true;
        showFileStatus(hint,"Открываю "+file.name+"…");
        const fileInputs=[...app.querySelectorAll("input[type=file]")];
        fileInputs.forEach(item=>{item.disabled=true;});
        try {
            if (file.size>64*1024*1024) throw Error("Размер файла превышает 64 МБ.");
            const mtf=/[.](mtf|mt)$/i.test(file.name);
            if (!mtf && !/[.]xml$/i.test(file.name)) throw Error("Выберите файл MTF или XML.");
            const test=mtf ? await readMtf(file)
                : readTest(new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer()),file.name);
            Object.assign(test,{filename:file.name,format:mtf ? "MTF" : "XML"});
            let duplicate=false;
            try {
                test.libraryId=await ocrCacheKey(file);
                if (test.libraryId) duplicate=await libraryTests.add({id:test.libraryId,title:test.title,
                    format:test.format,count:test.questions.length,importedAt:Date.now()},test);
            } catch {delete test.libraryId;}
            if (!label.isConnected) return;
            onOpen(test);
            if (duplicate || !test.libraryId) {
                const notice=statusLine(app);
                const detailsFooter=app.querySelector(".details-actions");
                detailsFooter?.before(notice);
                showFileStatus(notice,duplicate ? "Этот файл уже есть в библиотеке." : "Файл открыт. Библиотека недоступна.");
            }
        } catch(error) {
            if (hint.isConnected) showFileStatus(hint,error.message || "Не удалось открыть файл.",true);
        } finally {
            importingFiles=false;
            fileInputs.forEach(item=>{item.disabled=false;});
            presentUpdateOffer();
        }
    };
}

function questionGroup(test,q) {
    const groups=test.groups || [];
    return groups.length>1 ? groups.find(group=>group.id===q.group)?.name : "";
}

const zoomBody=dialog.querySelector(".zoom-body");
const zoomOut=document.querySelector("#zoomOut");
const zoomIn=document.querySelector("#zoomIn");
const zoomLevel=document.querySelector("#zoomLevel");
let zoomFactor=1;

function resizeZoom() {
    zoomLevel.value=Math.round(zoomFactor*100)+"%";
    zoomOut.disabled=zoomFactor<=1;
    zoomIn.disabled=zoomFactor>=3;
    for (const image of zoomBody.querySelectorAll("img")) {
        if (image.naturalWidth) image.style.width=Math.floor(Math.min(image.naturalWidth,zoomBody.clientWidth)*zoomFactor)+"px";
    }
}

function openZoom(title,images) {
    dialog.querySelector("#zoomTitle").textContent=title;
    zoomBody.replaceChildren(...images);
    zoomFactor=1;
    dialog.showModal();
    zoomBody.scrollTo(0,0);
    for (const image of images.flatMap(node=>node.matches("img") ? [node] : [...node.querySelectorAll("img")])) {
        if (!image.complete) image.addEventListener("load",resizeZoom,{once:true});
    }
    resizeZoom();
}

zoomOut.onclick=()=>{zoomFactor=Math.max(1,zoomFactor-.5);resizeZoom();};
zoomIn.onclick=()=>{zoomFactor=Math.min(3,zoomFactor+.5);resizeZoom();};

function showOriginals(parts) {
    const originals=parts.filter(part=>part.recognized && part.image);
    if (!originals.length) return;
    const figures=originals.map(part=>{
        const figure=document.createElement("figure");
        figure.className="original-figure";
        const image=add(figure,"img");
        image.src=part.image;
        image.alt=part.text;
        return figure;
    });
    openZoom("Исходные фрагменты",figures);
}

function originalAction(holder,parts) {
    button(holder,"Исходники",()=>showOriginals(parts),"original-action");
}

function allQuestionParts(q) {
    return [...q.question,...(q.choices || []).flatMap(choice=>choice.content),
        ...(q.prompts || []).flat(),...(q.targets || []).flat()];
}

function answerPanel(parent,q) {
    const section=add(parent,"section",null,"answer-panel");
    if (q.values) {
        add(section,"h3","Правильный ответ");
        const answer=q.range && q.range[0]!==q.range[1] ? q.range.join("–") : q.values.join(" или ");
        add(section,"p",answer,"answer-value");
    } else if (q.order) {
        add(section,"h3","Правильный порядок");
        const list=add(section,"ol",null,"review-list");
        q.prompts.map((parts,i)=>({parts,position:q.key[i]}))
            .sort((a,b)=>a.position-b.position).forEach(({parts},i)=>{
                const row=add(list,"li",null,"review-row");
                add(row,"span",String(i+1),"review-number");
                content(add(row,"div",null,"review-content"),parts,"Элемент "+(i+1));
            });
    } else if (q.prompts) {
        add(section,"h3","Соответствия");
        const table=add(section,"table",null,"pair-table");
        const headers=add(add(table,"thead"),"tr");
        add(headers,"th","Элемент").scope="col";
        add(headers,"th","Ответ").scope="col";
        const body=add(table,"tbody");
        q.prompts.forEach((parts,i)=>{
            const row=add(body,"tr");
            content(add(row,"td"),parts,"Элемент "+(i+1));
            content(add(row,"td"),q.targets[q.key[i]],"Ответ к элементу "+(i+1));
        });
    } else {
        add(section,"h3","Варианты ответа");
        const list=add(section,"ol",null,"review-list");
        q.choices.forEach((choice,i)=>{
            const row=add(list,"li",null,choice.correct ? "review-row is-correct" : "review-row");
            add(row,"span",String(i+1),"review-number");
            const block=add(row,"div",null,"review-content");
            content(block,choice.content,"Вариант "+(i+1));
            if (choice.correct) add(block,"span","✓ Верный ответ","correct-tag");
        });
    }
}
function showDecoded(test,onBack=showLibrary) {
    screen("decoded",onBack);
    topBar(test.title,onBack);
    queueOcr(test);
    const actions=add(app,"div",null,"actions");
    button(actions,"Пройти тест",()=>startTest(test,()=>showDecoded(test)),"primary");
    test.questions.forEach((q,i)=>{
        const card=add(app,"article",null,"card review-card");
        const header=add(card,"header",null,"review-header");
        add(header,"h2","Задание "+(i+1));
        originalAction(header,allQuestionParts(q));
        const group=questionGroup(test,q);
        if (group) add(card,"div",group,"category");
        content(add(card,"div",null,"question-content"),q.question,"Условие задания "+(i+1));
        answerPanel(card,q);
    });
    window.scrollTo(0,0);
}

function content(parent, parts, description, canZoom=true) {
    for (const part of parts) {
        const element=add(parent,"div",null,"content-part");
        const refresh=()=>{
            element.replaceChildren();
            const recognized=ocrEnabled && part.recognized;
            if (part.text && (!part.recognized || recognized)) {
                const block=add(element,"div",part.runs ? null : part.text,part.recognized ? "content ocr-text" : "content");
                for (const run of part.runs || []) {
                    if (run.position) add(block,run.position==="super" ? "sup" : "sub",run.text);
                    else block.append(document.createTextNode(run.text));
                }
            }
            if (!part.image || recognized) return;
            const figure=add(element,"figure",null,"content inline-figure");
            const image=add(figure,"img");
            image.src=part.image;
            image.alt=description;
            if (canZoom) image.onclick=event=>{
                if (parent.closest("label")) event.preventDefault();
                openZoom(description,[image.cloneNode()]);
            };
        };
        refresh();
        if (ocrEnabled && part.scan && !part.ocrDone) {
            const previous=ocrViews.get(part) || [];
            ocrViews.set(part,[...previous.filter(view=>view.element.isConnected),{element,refresh}]);
        }
    }
}

function numberFrom(input) {
    const s = input.trim().replace(",",".");
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s) ? Number(s) : NaN;
}

const pickerDialog=document.querySelector("#answerPicker");
const pickerClose=document.querySelector("#pickerClose");
const pickerClear=document.querySelector("#pickerClear");
pickerClose.onclick=()=>pickerDialog.close();

function choiceField(parent,item,j,picked) {
    const row=add(parent,"div",null,item.order ? "pair pick-order" : "pair pick-match");
    content(add(row,"div"),item.prompts[j],"Элемент "+(j+1));
    const input=add(row,"input");
    input.type="hidden";
    input.dataset.index=j;
    const limit=item.order ? item.prompts.length : item.targets.length;
    input.value=Number.isInteger(picked) && picked>=0 && picked<limit ? picked : "";
    const trigger=button(row,"",openPicker,"pair-choice");
    trigger.setAttribute("aria-haspopup","dialog");
    trigger.setAttribute("aria-controls","answerPicker");
    refresh();

    function refresh() {
        trigger.replaceChildren();
        const value=input.value==="" ? -1 : Number(input.value);
        trigger.dataset.picked=String(value>=0);
        const title=item.order ? "Выбрать позицию" : "Выбрать ответ";
        trigger.setAttribute("aria-label",value<0 ? title : title+", выбран номер "+(value+1));
        if (value<0) add(trigger,"span",title,"picker-caption");
        else {
            add(trigger,"span",String(value+1),"picker-number");
            if (item.order) add(trigger,"span","Позиция","picker-caption");
            else content(add(trigger,"div",null,"picker-caption"),
                item.targets[value],"Вариант "+(value+1),false);
            const mark=add(trigger,"span","✓","picker-check");
            mark.setAttribute("aria-hidden","true");
        }
    }

    function choose(value) {
        input.value=value;
        refresh();
        input.dispatchEvent(new Event("change",{bubbles:true}));
        pickerDialog.close();
        trigger.focus({preventScroll:true});
    }

    function openPicker() {
        document.querySelector("#pickerTitle").textContent=item.order ? "Место в порядке" : "Выберите соответствие";
        const prompt=pickerDialog.querySelector(".picker-prompt");
        prompt.replaceChildren();
        content(prompt,item.prompts[j],"Элемент "+(j+1),false);
        const options=pickerDialog.querySelector(".picker-options");
        options.replaceChildren();
        options.classList.toggle("positions",item.order===true);
        for (let n=0;n<limit;n++) {
            const option=button(options,"",()=>choose(String(n)),item.order ? "picker-option positions-only" : "picker-option");
            const selected=input.value===String(n);
            option.setAttribute("aria-pressed",String(selected));
            add(option,"span",String(n+1),"picker-number");
            if (!item.order) content(add(option,"div",null,"picker-caption"),item.targets[n],"Вариант "+(n+1),false);
            if (selected) {
                const mark=add(option,"span","✓","picker-check");
                mark.setAttribute("aria-hidden","true");
            }
        }
        pickerClear.hidden=input.value==="";
        pickerClear.onclick=()=>choose("");
        pickerDialog.showModal();
        pickerDialog.scrollTop=0;
        (options.querySelector('[aria-pressed="true"]') || options.firstElementChild)?.focus({preventScroll:true});
    }
    return input;
}

function showQuestion(test, answers, index) {
    const exit=()=>confirmAction("Выйти из теста?",storageFailed
        ? "Не удалось записать прогресс на устройство. Можно продолжить в этом сеансе с главного экрана."
        : "Продолжить с этого задания можно с главного экрана.","Выйти",async ()=>{
        await flushProgress?.();
        test.exitTo();
    });
    screen("practice",exit);
    const item=test.questions[index];
    const header=add(app,"header",null,"exam-header");
    const heading=add(header,"div",null,"top-bar exam-heading");
    iconButton(heading,"back","Выйти из теста",exit);
    add(heading,"h1",test.title);
    const navigator=iconButton(heading,"grid","Все задания",openNavigator);
    navigator.setAttribute("aria-haspopup","dialog");
    const meta=add(header,"div",null,"exam-meta");
    add(meta,"span","Задание "+(index+1)+" из "+test.questions.length);
    const points=item.points ?? 1;
    const suffix=points%100>=11 && points%100<=14 ? "баллов"
        : points%10===1 ? "балл" : points%10>=2 && points%10<=4 ? "балла" : "баллов";
    add(meta,"span",points+" "+suffix);
    const progress=add(header,"progress");
    progress.max=test.questions.length;
    progress.value=index+1;
    progress.setAttribute("aria-label","Номер задания");
    const question = add(app,"section",null,"question-section");
    const group=questionGroup(test,item);
    if (group) add(question,"div",group,"category");
    const hasPrompt=item.question.some(part=>part.image || (part.text && !/^\d+[.)]?$/.test(part.text.trim())));
    question.hidden=!hasPrompt && !group;
    if (hasPrompt) {
        content(question,item.question,"Условие задания "+(index+1));
        originalAction(question,item.question);
    }
    const area = add(app,"section",null,"answer-section");
    add(area,"h2",item.values ? "Введите число" : item.order ? "Укажите порядок" : item.prompts ? "Установите соответствие" : item.multiple ? "Выберите варианты" : "Выберите вариант");
    let inputs;
    if (item.values) {
        const input = add(area,"input",null,"answer");
        input.inputMode = "decimal";
        input.setAttribute("aria-label","Числовой ответ");
        input.value = answers[index] || "";
        inputs = [input];
    } else if (item.prompts) {
        const orderMap=item.order ? item.orderMap || item.prompts.map((_,i)=>i) : item.prompts.map((_,i)=>i);
        const counter=add(area,"p",null,"muted selection-count");
        counter.setAttribute("role","status");
        inputs=orderMap.map(j=>choiceField(area,item,j,answers[index]?.[j]));
        const updateCount=()=>{
            const filled=inputs.filter(input=>input.value!=="").length;
            counter.textContent=(item.order ? "Позиций указано: " : "Пар выбрано: ")+filled+" из "+inputs.length;
        };
        inputs.forEach(input=>input.addEventListener("change",updateCount));
        updateCount();
    } else {
        inputs = item.choices.map((choice,j) => {
            const label = add(area,"label",null,"option");
            const input = add(label,"input");
            input.type = item.multiple ? "checkbox" : "radio";
            input.name = "answer";
            input.setAttribute("aria-label","Вариант "+(j+1));
            input.checked = (answers[index] || []).includes(j);
            content(add(label,"span"),choice.content,"Вариант "+(j+1));
            return input;
        });
    }
    originalAction(area,allQuestionParts(item).slice(item.question.length));

    const save = () => {
        if (item.values) answers[index]=inputs[0].value.trim();
        else if (item.prompts) {
            answers[index]=[];
            inputs.forEach(input=>answers[index][Number(input.dataset.index)]=input.value==="" ? -1 : Number(input.value));
        } else answers[index]=inputs.flatMap((entry,j)=>entry.checked ? [j] : []);
    };
    flushProgress=()=>{
        save();
        return storeProgress(answers,index);
    };
    for (const input of inputs) {
        input.addEventListener(item.values ? "input" : "change",()=>{flushProgress?.();});
    }
    storeProgress(answers,index);

    function openNavigator() {
        save();
        questionNav.replaceChildren();
        const header=add(questionNav,"div",null,"picker-header");
        add(header,"h2","Все задания").id="questionNavTitle";
        button(header,"Закрыть",()=>questionNav.close(),"text-action");
        const done=test.questions.filter((q,i)=>validAnswer(q,answers[i])).length;
        add(questionNav,"p","Отвечено "+done+" из "+test.questions.length,"muted");
        const grid=add(questionNav,"div",null,"question-grid");
        test.questions.forEach((q,i)=>{
            const answered=validAnswer(q,answers[i]);
            const status=answered ? "Отвечено" : "Без ответа";
            const pick=button(grid,(i+1)+(answered ? " ✓" : ""),()=>{
                questionNav.close();
                if (i!==index) showQuestion(test,answers,i);
            },i===index ? "primary" : answered ? "answered" : "");
            pick.setAttribute("aria-label","Задание "+(i+1)+". "+status+(i===index ? ". Текущее." : "."));
            if (i===index) pick.setAttribute("aria-current","step");
        });
        add(questionNav,"p","✓ Отвечено · Пустая ячейка — без ответа","muted");
        questionNav.showModal();
        questionNav.scrollTop=0;
    }

    function requestFinish() {
        const skipped=test.questions.filter((q,i)=>!validAnswer(q,answers[i])).length;
        if (!skipped) {finishAttempt(test,answers);return;}
        confirmAction("Завершить тест?","Без ответа: "+skipped+" из "+test.questions.length+
            ". За них будет 0 баллов.","Завершить",()=>finishAttempt(test,answers));
    }

    const footer=add(app,"footer",null,"exam-footer");
    const error=add(footer,"p",null,"alert");
    error.hidden=true;
    error.setAttribute("role","status");
    const controls=add(footer,"div",null,"exam-actions");
    const prev=iconButton(controls,"back","Предыдущее задание",()=>{save();showQuestion(test,answers,index-1);});
    prev.disabled = index === 0;
    const last = index+1 === test.questions.length;
    button(controls,last ? "Завершить" : "Далее",() => {
        save();
        if (!validAnswer(item,answers[index])) {
            error.textContent=item.values ? "Введите число." : item.prompts ? "Проверьте все номера." : "Выберите ответ.";
            error.hidden=false;
            return;
        }
        if (last) requestFinish();
        else showQuestion(test,answers,index+1);
    },"primary");
    const extra=add(footer,"div",null,"exam-extra");
    button(extra,last ? "К списку заданий" : "Пропустить задание",()=>{
        save();
        if (last) openNavigator();
        else showQuestion(test,answers,index+1);
    },"text-action");
    button(extra,"Завершить досрочно",()=>{
        save();
        const skipped=test.questions.filter((q,i)=>!validAnswer(q,answers[i])).length;
        confirmAction("Завершить тест досрочно?",skipped
            ? "Без ответа: "+skipped+" из "+test.questions.length+". За них будет 0 баллов."
            : "Показать результат этой попытки?","Завершить",()=>finishAttempt(test,answers));
    },"finish-early");
    window.scrollTo(0,0);
}

function validAnswer(item,value) {
    if (item.values) return Number.isFinite(numberFrom(String(value ?? "")));
    if (!Array.isArray(value) || !value.length) return false;
    if (!item.prompts) return (item.multiple || value.length===1) &&
        value.every(n=>Number.isInteger(n) && n>=0 && n<item.choices.length);
    const limit=item.order ? item.prompts.length : item.targets.length;
    return value.length===item.prompts.length && item.prompts.every((_,j)=>
        Number.isInteger(value[j]) && value[j]>=0 && value[j]<limit) &&
        (!item.order || new Set(value).size===value.length);
}

function finishAttempt(test,answers) {
    const graded=test.questions.map((q,i)=>validAnswer(q,answers[i]) ? answers[i] : null);
    const submitted=answers.map(a=>Array.isArray(a) ? a.slice() : a);
    const {exitTo,...saved}=test;
    const evaluation=evaluateAttempt(test,graded);
    const endedAt=Date.now();
    const summary={title:test.title,endedAt,libraryId:test.libraryId,score:evaluation.score,total:evaluation.total,
        correct:evaluation.results.filter(Boolean).length,count:test.questions.length,
        grade:evaluation.grade?.label || evaluation.grade?.value};
    currentAttempt=null;
    const card=showResult(test,graded,submitted,evaluation);
    const record={test:saved,graded,submitted,evaluation};
    function persist() {
        completedTests.finish(record,summary).catch(()=>{
            if (!card.isConnected) return;
            const notice=add(card,"p","Не удалось сохранить результат в историю.","alert");
            const retry=button(card,"Повторить сохранение",()=>{
                notice.remove();
                retry.remove();
                persist();
            });
        });
    }
    persist();
}

const attemptDate=new Intl.DateTimeFormat("ru",{dateStyle:"medium",timeStyle:"short"});
const pointsFormat=new Intl.NumberFormat("ru",{maximumFractionDigits:2});

async function showHistory() {
    screen("history",showLibrary);
    topBar("История");
    const list=add(app,"div",null,"history-list");
    const status=add(list,"p","Загружаю результаты…","muted");
    status.setAttribute("role","status");
    try {
        const entries=await completedTests.read("historyIndex");
        if (!list.isConnected) return;
        if (!entries.length) {
            status.textContent="Завершённых попыток пока нет.";
            return;
        }
        status.remove();
        entries.reverse().forEach(entry=>historyRow(list,entry,showHistory));
    } catch {
        if (list.isConnected) status.textContent="История недоступна на этом устройстве.";
    }
}

function historyRow(parent,entry,onBack,style="") {
    const row=button(parent,null,async ()=>{
        if (row.disabled) return;
        row.disabled=true;
        try {
            const record=await completedTests.read("history",entry.id);
            if (record && row.isConnected) showResult(record.test,record.graded,record.submitted,record.evaluation,onBack);
        } catch {
            if (row.isConnected) add(parent,"p","Не удалось открыть сохранённую попытку.","alert");
        } finally {row.disabled=false;}
    },"history-entry "+style);
    icon(add(row,"span",null,"tile-icon"),"history");
    const detail=add(row,"span",null,"tile-body");
    add(detail,"strong",entry.title);
    add(detail,"span",pointsFormat.format(entry.score)+" из "+pointsFormat.format(entry.total)+" баллов","muted");
    const date=add(detail,"time",attemptDate.format(entry.endedAt));
    date.dateTime=new Date(entry.endedAt).toISOString();
    if (entry.grade!==undefined) add(detail,"span","Оценка "+entry.grade,"history-grade");
    add(row,"span",pointsFormat.format(entry.total ? entry.score/entry.total*100 : 0)+"%","tile-score");
}

function answerComparison(parent,q,answer,ok) {
    const section=add(parent,"section",null,"submitted-answer");
    add(section,"h3","Проверка ответа");
    if (q.values) {
        const entered=typeof answer==="string" ? answer.trim() : "";
        const expected=q.range && q.range[0]!==q.range[1] ? q.range.join("–") : q.values.join(" или ");
        const row=add(section,"div",null,"comparison-row");
        const yours=add(row,"div",null,entered && !ok ? "comparison-cell comparison-error" : "comparison-cell");
        add(yours,"span","Ваш ответ","comparison-label");
        add(yours,"div",entered || "Без ответа");
        const correct=add(row,"div",null,"comparison-cell comparison-correct");
        add(correct,"span","Правильный ответ","comparison-label");
        add(correct,"div",expected);
        if (entered && !Number.isFinite(numberFrom(entered))) {
            add(section,"p","Введённый ответ не распознан как число.","alert");
        }
        return;
    }
    const selected=Array.isArray(answer) ? answer : [];
    if (q.prompts) {
        const seen=q.order ? selected.filter(n=>Number.isInteger(n) && n>=0) : [];
        const list=add(section,"div",null,"comparison-list");
        q.prompts.forEach((parts,i)=>{
            const actual=selected[i];
            const expected=q.key[i];
            const filled=Number.isInteger(actual) && actual>=0 &&
                actual<(q.order ? q.prompts.length : q.targets.length);
            const duplicate=q.order && filled && seen.filter(n=>n===actual).length>1;
            const correct=filled && actual===expected && !duplicate;
            const item=add(list,"article",null,"comparison-item");
            const heading=add(item,"div",null,"comparison-title");
            content(add(heading,"div"),parts,"Элемент "+(i+1));
            const status=duplicate ? "Повтор позиции" : correct ? "Верно" : filled ? "Ошибка" : "Пропущено";
            add(heading,"span",status,"result-status "+(correct ? "correct" : filled ? "wrong" : "skipped"));
            const row=add(item,"div",null,"comparison-row");
            const yours=add(row,"div",null,filled && !correct ? "comparison-cell comparison-error" : "comparison-cell");
            add(yours,"span",q.order ? "Ваша позиция" : "Ваш ответ","comparison-label");
            if (!filled) add(yours,"div","Без ответа");
            else if (q.order) add(yours,"div",String(actual+1));
            else content(yours,q.targets[actual],"Выбранное соответствие");
            const right=add(row,"div",null,"comparison-cell comparison-correct");
            add(right,"span",q.order ? "Правильная позиция" : "Правильный ответ","comparison-label");
            if (q.order) add(right,"div",String(expected+1));
            else content(right,q.targets[expected],"Правильное соответствие");
        });
        return;
    }
    const list=add(section,"ol",null,"review-list");
    q.choices.forEach((choice,i)=>{
        const chosen=selected.includes(i);
        const style=choice.correct ? "review-row is-correct" : chosen ? "review-row comparison-error" : "review-row";
        const row=add(list,"li",null,style);
        add(row,"span",String(i+1),"review-number");
        const cell=add(row,"div",null,"review-content");
        content(cell,choice.content,"Вариант "+(i+1));
        if (choice.correct) add(cell,"span",chosen ? "✓ Вы выбрали правильный ответ" :
            "✓ Правильный ответ · не выбран","correct-tag");
        else if (chosen) add(cell,"span",q.multiple ? "✕ Лишний вариант · ваш выбор" :
            "✕ Неверный ответ · ваш выбор","correct-tag");
    });
}

function reviewResults(parent,test,answers,results,submitted,initialFilter="all") {
    const section=add(parent,"section",null,"result-review");
    const title=add(section,"h2","Разбор ответов");
    title.id="review-title";
    section.setAttribute("aria-labelledby",title.id);
    const filters=add(section,"div",null,"result-filters");
    filters.setAttribute("role","group");
    filters.setAttribute("aria-label","Фильтр ответов");
    const empty=add(section,"p","В этой категории нет заданий.","muted");
    empty.setAttribute("role","status");
    empty.hidden=true;
    const labels={correct:"Верно",wrong:"Ошибка",skipped:"Без ответа"};
    const items=results.map((ok,i)=>{
        const answer=validAnswer(test.questions[i],answers[i]) ? answers[i] : null;
        const status=answer===null ? "skipped" : ok ? "correct" : "wrong";
        const details=add(section,"details",null,"result-item");
        const summary=add(details,"summary");
        add(summary,"span","Задание "+(i+1));
        add(summary,"span",labels[status],"result-status "+status);
        details.addEventListener("toggle",()=>{
            if (!details.open || details.querySelector(".review-card")) return;
            const q=test.questions[i];
            const review=add(details,"div",null,"review-card");
            content(add(review,"div",null,"question-content"),q.question,"Условие задания "+(i+1));
            answerComparison(review,q,submitted[i],ok);
            originalAction(review,allQuestionParts(q));
        });
        return {details,status};
    });

    const selectors=[
        ["all","Все"],["correct","Правильные"],["wrong","Неправильные"],["skipped","Без ответа"]
    ];
    for (const [type,label] of selectors) {
        const count=type==="all" ? items.length : items.filter(item=>item.status===type).length;
        if (type==="skipped" && !count) continue;
        const filter=button(filters,label+" · "+count,()=>{
            for (const other of filters.children) other.setAttribute("aria-pressed",String(other===filter));
            for (const item of items) item.details.hidden=type!=="all" && item.status!==type;
            empty.hidden=count!==0;
        });
        filter.setAttribute("aria-pressed","false");
        if (type===initialFilter) filter.click();
    }
}

function evaluateAttempt(test,answers) {
    const results = test.questions.map((q,i) => {
        if (!validAnswer(q,answers[i])) return false;
        if (q.values) {
            const answer=numberFrom(String(answers[i] ?? ""));
            return q.range ? answer>=q.range[0] && answer<=q.range[1] : q.values.includes(answer);
        }
        if (q.prompts) return q.key.every((match,j)=>match===answers[i]?.[j]);
        return q.choices.every((choice,j) => choice.correct === (answers[i] || []).includes(j));
    });
    const total=test.questions.reduce((sum,q)=>sum+(q.points ?? 1),0);
    const scores=test.questions.map((q,i)=>{
        const points=q.points ?? 1;
        if (results[i]) return points;
        if (!test.partial || !validAnswer(q,answers[i])) return 0;
        if (q.prompts) return points*q.key.filter((match,j)=>match===answers[i]?.[j]).length/q.key.length;
        if (!q.multiple) return 0;
        const correct=q.choices.filter(c=>c.correct).length;
        const selected=answers[i] || [];
        const truePositive=selected.filter(j=>q.choices[j]?.correct).length;
        const incorrect=selected.length-truePositive;
        return points*Math.max(0,2*truePositive-correct-incorrect)/correct;
    });
    const score=scores.reduce((sum,value)=>sum+value,0);
    const percent=total ? score/total*100 : 0;
    const value=test.percentage===false ? score : percent;
    const grade=(test.grades || []).filter(g=>value+1e-8>=g.min).sort((a,b)=>a.min===b.min ?
        (b.value-a.value) : b.min-a.min)[0];
    return {results,scores,total,score,percent,grade};
}

function showResult(test,answers,submitted=answers,evaluation=evaluateAttempt(test,answers),onBack=showLibrary) {
    const {results,scores,total,score,percent,grade}=evaluation;
    screen("result",onBack);
    topBar("Результаты",onBack);
    const card=add(app,"section",null,"result-overview");
    const circle=add(card,"div",null,"result-circle");
    circle.style.setProperty("--percent",Math.min(100,Math.max(0,percent))+"%");
    const center=add(circle,"div",null,"result-circle-center");
    add(center,"strong",pointsFormat.format(percent)+"%");
    add(center,"span",pointsFormat.format(score)+" из "+pointsFormat.format(total)+" баллов","muted");
    add(card,"h2","Тест завершён!");
    add(card,"p",test.title,"muted");
    if (grade) add(card,"p","Оценка "+(grade.label || grade.value),"grade");
    const right=results.filter(Boolean).length;
    const skipped=test.questions.filter((q,i)=>!validAnswer(q,answers[i])).length;
    const stats=add(card,"div",null,"result-stats");
    for (const [label,value,status] of [["Верно",right,"correct"],["Ошибки",results.length-right-skipped,"wrong"],["Пропущено",skipped,"skipped"]]) {
        const cell=add(stats,"div",null,status);
        add(cell,"strong",String(value));
        add(cell,"span",label);
    }
    const groups=(test.groups || []).filter(g=>test.questions.some(q=>q.group===g.id));
    if (groups.length>1) for (const group of groups) {
        const totals=test.questions.reduce(([earned,max],q,i)=>q.group===group.id
            ? [earned+scores[i],max+(q.points ?? 1)] : [earned,max],[0,0]);
        add(card,"p",group.name+" — "+totals.join(" / "),"muted");
    }
    const actions=add(app,"footer",null,"details-actions result-actions");
    button(actions,"Разобрать ошибки",()=>{
        screen("review",()=>showResult(test,answers,submitted,evaluation,onBack));
        topBar("Разбор ответов",backAction);
        queueOcr(test.original || test);
        reviewResults(app,test,answers,results,submitted,results.length-right-skipped ? "wrong" : skipped ? "skipped" : "all");
        button(app,"На главную",showLibrary,"text-action");
    },"primary");
    button(actions,"Пройти заново",()=>startTest(test.original || test));
    button(actions,"На главную",showLibrary,"text-action");
    window.scrollTo(0,0);
    return card;
}
document.querySelector("#closeZoom").onclick = () => dialog.close();
for(const modal of document.querySelectorAll("dialog")) modal.addEventListener("close",presentUpdateOffer);
showLibrary();
if (window.AndroidUpdates) window.AndroidUpdates.check(true);
