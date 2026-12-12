// Human-authored realistic requests; catalog definitions are imported live.
export const requests = [
 {request:'List files in the workspace directory',required:['workspace_list']},
 {request:'Read a UTF-8 file and inspect its JSON pointers',required:['workspace_read']},
 {request:'Write the revised report to a workspace file',required:['workspace_write']},
 {request:'Run a terminal command from the workspace',required:['workspace_shell']},
 {request:'List open browser tabs and their addresses',required:['browser_tabs']},
 {request:'Open a new browser tab with a URL',required:['browser_tab_new']},
 {request:'Close a browser tab',required:['browser_tab_close']},
 {request:'Make another browser tab active',required:['browser_tab_select']},
 {request:'Search earlier conversation messages',required:['conversation_search']},
 {request:'Read the original source of a conversation summary',required:['conversation_zoom']},
];
