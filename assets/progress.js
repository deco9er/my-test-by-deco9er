"use strict";

const attemptDatabase=new Promise((resolve,reject)=>{
    const request=indexedDB.open("mytest-local",1);
    request.onupgradeneeded=()=>request.result.createObjectStore("attempt");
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
