import React from 'react';
import {coverageMap} from '../desktop/coverage-map.mjs';
export default function CoverageView({plans=[],records={}}){
 const rows=coverageMap({...records,plans});
 return <details><summary>Coverage</summary><p>Only explicitly linked host observations count as checked. Checks cover their observed predicates, not all behavior.</p>
 {!rows.length?<p>No requirements or linked checks are recorded yet.</p>:<table><thead><tr><th>Requirement</th><th>Task</th><th>Changed source</th><th>Check</th><th>Observed result</th><th>Status</th></tr></thead><tbody>{rows.map((row,index)=><tr key={row.requirement.id+':'+index}><td>{row.requirement.text}</td><td>{row.task?.name||'No linked task'}</td><td>{row.paths.join(', ')||'No linked source'}</td><td>{row.check?.kind||'No linked check'}</td><td>{row.result?row.result.status+' at '+row.result.at:'No observation'}</td><td>{row.status}</td></tr>)}</tbody></table>}
 </details>;
}
