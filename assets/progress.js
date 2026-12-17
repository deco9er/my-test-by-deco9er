"use strict";

const attemptDatabase=new Promise((resolve,reject)=>{
    const request=indexedDB.open("mytest-local",3);
    request.onupgradeneeded=()=>{
        const db=request.result;
        if (!db.objectStoreNames.contains("attempt")) db.createObjectStore("attempt");
        if (!db.objectStoreNames.contains("history")) db.createObjectStore("history",{autoIncrement:true});
        if (!db.objectStoreNames.contains("library")) db.createObjectStore("library",{keyPath:"id"});
        if (!db.objectStoreNames.contains("libraryIndex")) db.createObjectStore("libraryIndex",{keyPath:"id"});
        if (!db.objectStoreNames.contains("historyIndex")) db.createObjectStore("historyIndex");
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
});
attemptDatabase.catch(()=>{});

async function attemptTransaction(write,run) {
    const db=await attemptDatabase;
    return new Promise((resolve,reject)=>{
        const tx=db.transaction("attempt",write ? "readwrite" : "readonly");
        const result=run(tx.objectStore("attempt"));
        tx.oncomplete=()=>resolve(result?.result);
        tx.onabort=()=>reject(tx.error || Error("Хранилище недоступно."));
    });
}

const savedTest={
    async load() {
        const db=await attemptDatabase;
        return new Promise((resolve,reject)=>{
            const tx=db.transaction("attempt","readonly");
            const store=tx.objectStore("attempt");
            const test=store.get("test");
            const progress=store.get("progress");
            tx.oncomplete=()=>resolve(test.result && progress.result
                ? {test:test.result,...progress.result} : null);
            tx.onabort=()=>reject(tx.error);
        });
    },
    begin(test) {
        return attemptTransaction(true,store=>{
            store.put(test,"test");
            store.put({answers:[],index:0},"progress");
        });
    },
    save(answers,index) {
        return attemptTransaction(true,store=>store.put({answers,index},"progress"));
    },
    clear() {
        return attemptTransaction(true,store=>store.clear());
    }
};

const completedTests={
    async finish(record,summary) {
        const db=await attemptDatabase;
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(["attempt","history","historyIndex"],"readwrite");
            const insert=tx.objectStore("history").add(record);
            insert.onsuccess=()=>tx.objectStore("historyIndex").put({...summary,id:insert.result},insert.result);
            const attempts=tx.objectStore("attempt");
            const active=attempts.get("test");
            active.onsuccess=()=>{
                if (active.result && active.result.attemptId===record.test.attemptId) attempts.clear();
            };
            tx.oncomplete=resolve;
            tx.onabort=()=>reject(tx.error || Error("Не удалось сохранить результат."));
        });
    },
    async read(store,key) {
        const db=await attemptDatabase;
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(store,"readonly");
            const table=tx.objectStore(store);
            const request=key===undefined ? table.getAll() : table.get(key);
            request.onsuccess=()=>resolve(request.result);
            request.onerror=()=>reject(request.error);
        });
    }
};

const libraryTests={
    async add(entry,test) {
        const db=await attemptDatabase;
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(["library","libraryIndex"],"readwrite");
            const index=tx.objectStore("libraryIndex");
            const request=index.get(entry.id);
            let duplicate=false;
            request.onsuccess=()=>{
                duplicate=Boolean(request.result);
                if (duplicate) return;
                index.add(entry);
                tx.objectStore("library").add({id:entry.id,test});
            };
            tx.oncomplete=()=>resolve(duplicate);
            tx.onabort=()=>reject(tx.error || Error("Не удалось сохранить тест."));
        });
    },
    list() {return completedTests.read("libraryIndex");},
    get(id) {return completedTests.read("library",id);}
};
