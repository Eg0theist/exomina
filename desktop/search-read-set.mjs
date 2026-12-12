// A read-only view over ordinary, single-threaded JSON-like Store data.
// Store nodes are mutable data records: no getters or frozen object-valued
// properties. This is not a general-purpose view for arbitrary JS objects.
// Records dependencies, not a second text corpus. Raw aliases can keep writing:
// a final synchronous validation checks their values before publication.
export class SearchReadSet {
  #original=Symbol('original search value');
  constructor({onChange}={}){
    this.objects=new WeakMap();this.records=[];this.changed=false;this.size=0;
    this.onChange=onChange;
    // Share the handler: a large history must not allocate closures per message.
    this.handler={
      get:(target,key)=>{
        if(key===this.#original)return target;
        const value=Reflect.get(target,key,target),record=this.objects.get(target);
        this.remember(record,key,value);
        return this.view(value);
      },
      ownKeys:target=>{
        const keys=Reflect.ownKeys(target),record=this.objects.get(target);
        if(record.keys&&!sameKeys(record.keys,keys))this.markChanged();
        else if(!record.keys){record.keys=keys;this.size+=keys.length;}
        return keys;
      },
      has:(target,key)=>{
        const present=Reflect.has(target,key),record=this.objects.get(target);
        record.presence??=new Map();
        if(record.presence.has(key)){if(record.presence.get(key)!==present)this.markChanged();}
        else{record.presence.set(key,present);this.size++;}
        return present;
      },
      getOwnPropertyDescriptor:(target,key)=>{
        const descriptor=Reflect.getOwnPropertyDescriptor(target,key),record=this.objects.get(target);
        record.descriptors??=new Map();
        if(record.descriptors.has(key)){if(!sameDescriptor(record.descriptors.get(key),descriptor))this.markChanged();}
        else{record.descriptors.set(key,descriptor);this.size++;}
        // Descriptors must not expose a raw nested object outside the read set.
        return descriptor&&'value'in descriptor?{...descriptor,value:this.view(descriptor.value)}:descriptor;
      },
      set(){throw Error('Search views are read-only.');},
      deleteProperty(){throw Error('Search views are read-only.');},
      defineProperty(){throw Error('Search views are read-only.');},
    };
  }
  markChanged(){
    if(this.changed)return;
    this.changed=true;this.onChange?.();
  }
  remember(record,key,value){
    if(record.indexed&&typeof key==='string'){
      const index=Number(key),values=record.indexed;
      if(Number.isInteger(index)&&index>=0&&index<4294967295&&String(index)===key){
        if(index<values.length){if(!Object.is(values[index],value))this.markChanged();return;}
        // Distant indices must not allocate sparse tracking storage. A key
        // observed out of order keeps its original generic baseline forever.
        if(index===values.length&&!hasProperty(record.properties,key)){
          values.push(value);this.size++;return;
        }
      }
    }
    const properties=record.properties;
    // Most messages read only a handful of fields. Avoid a Map per message;
    // wide arrays/answer maps switch to indexed lookup after sixteen fields.
    if(Array.isArray(properties)){
      for(let index=0;index<properties.length;index+=2)if(properties[index]===key){
        if(!Object.is(properties[index+1],value))this.markChanged();return;
      }
      properties.push(key,value);this.size++;
      if(properties.length>=32){
        record.properties=new Map();
        for(let index=0;index<properties.length;index+=2)record.properties.set(properties[index],properties[index+1]);
      }
    }else if(properties.has(key)){if(!Object.is(properties.get(key),value))this.markChanged();}
    else{properties.set(key,value);this.size++;}
  }
  view(value){
    if(!value||typeof value!=='object')return value;
    const previous=this.objects.get(value);if(previous)return previous.proxy;
    const proxy=new Proxy(value,this.handler),record={target:value,proxy,properties:[],keys:null,descriptors:null,presence:null};
    // Tiny nested arrays keep the existing small list. Only long arrays get a
    // second representation for contiguous numeric observations.
    if(Array.isArray(value)&&value.length>=32)record.indexed=[];
    this.objects.set(value,record);this.records.push(record);
    return proxy;
  }
  // The private key unwraps this request's proxies without another WeakMap
  // entry for every observed message. It is neither enumerable nor recorded.
  original(value){return value&&typeof value==='object'?(value[this.#original]||value):value;}
  // Do not yield in this barrier: that would reopen races on earlier negatives,
  // membership, ordering and the extra match that proves truncation.
  validate(){
    if(this.changed)return false;
    for(const {target,properties,keys,descriptors,presence,indexed} of this.records){
      if(indexed)for(let index=0;index<indexed.length;index++)if(!Object.is(target[index],indexed[index]))return false;
      if(Array.isArray(properties)){
        for(let index=0;index<properties.length;index+=2)if(!Object.is(Reflect.get(target,properties[index],target),properties[index+1]))return false;
      }else for(const [key,value] of properties)if(!Object.is(Reflect.get(target,key,target),value))return false;
      if(keys&&!sameKeys(keys,Reflect.ownKeys(target)))return false;
      if(presence)for(const [key,present] of presence)if(Reflect.has(target,key)!==present)return false;
      if(descriptors)for(const [key,descriptor] of descriptors)
        if(!sameDescriptor(Reflect.getOwnPropertyDescriptor(target,key),descriptor))return false;
    }
    return true;
  }
}
function hasProperty(properties,key){
  if(!Array.isArray(properties))return properties.has(key);
  for(let index=0;index<properties.length;index+=2)if(properties[index]===key)return true;
  return false;
}
const sameKeys=(a,b)=>a.length===b.length&&a.every((key,index)=>key===b[index]);

const sameDescriptor=(a,b)=>a===undefined||b===undefined?a===b:
  ['configurable','enumerable','writable','value','get','set'].every(key=>Object.is(a[key],b[key]));
