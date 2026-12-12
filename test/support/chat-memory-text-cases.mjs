// Frozen independently before the repair; identifiers are synthetic source labels.
export const chatTextCases=[
 ['user','head-one\0afterneedleone','afterneedleone'],
 ['assistant','head-two\0afterneedletwo','afterneedletwo'],
 ['tool','head-three\0afterneedlethree','afterneedlethree'],
 ['echo','head-four\0afterneedlefour','afterneedlefour'],
 ['user','\0leadingneedlefive','leadingneedlefive'],
 ['assistant','tailneedlesix\0','tailneedlesix'],
 ['tool','firstneedleseven\0\0afterneedleseven\0終😀','afterneedleseven'],
 ['echo','Grüße 😀\r\n\0東京 afterneedleeight\r\n','afterneedleeight'],
 ['user','plainneedlenine','plainneedlenine'],
 ['assistant','Grüße 東京 😀 plainneedleten','plainneedleten'],
 ['tool','plainneedleeleven\nnext line','plainneedleeleven'],
 ['echo','plainneedletwelve\r\nfinal','plainneedletwelve']
].map(([kind,text,query],id)=>Object.freeze({id,kind,role:['user','assistant'].includes(kind)?kind:'tool',text,query,key:'synthetic-'+id}));
