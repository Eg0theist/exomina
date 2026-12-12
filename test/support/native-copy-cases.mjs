export const copyFamilies = Object.freeze(['synchronous-success','delayed-success','immediate-rejection','delayed-rejection','synchronous-throw','overlap']);
export const copyRoutes = Object.freeze(['file-action','file-menu','app-menu','browser-menu']);
export const copyCards = Object.freeze(copyFamilies.flatMap(family => copyRoutes.map(route => Object.freeze({id:`${route}/${family}`,route,family}))));
export const copyPayloads = Object.freeze(['https://example.test/copy/%E9%9B%AA?q=one&x=two#🪴','https://example.test/copy/second?x=β#🧭']);
