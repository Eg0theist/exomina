import React from 'react';
import {COMPOSER_COMMANDS} from '../desktop/composer-commands.mjs';
export default function ComposerCommandHelp({onClose,onPick}) {
  return <section className="prompt-suggestions" aria-label="Chat command help"><div><strong>Chat commands</strong><button type="button" className="text-button" onClick={onClose}>Close command help</button></div><p>Commands open drafts or saved work. Review and save a draft before starting it. Saved prompts with the same name take priority.</p>{COMPOSER_COMMANDS.filter(c=>c.name!=='help').map(command=><button key={command.name} type="button" onClick={()=>onPick('/'+command.name)}><code>{command.usage}</code><span>{command.description}</span></button>)}<p>/goal prepares an Exomina work plan, with a request budget and review steps. /loop prepares a recurring task with a run limit; a run may use multiple AI requests. The PC must stay awake and Exomina open. These commands keep the usual permissions.</p></section>;
}
