/** Visible in the message box before sending, so the person sees exactly what
 * the AI is asked to do. Changes go through app_control's review step; setup
 * never widens access, starts spending or connects outbound messaging.
 */
export const SETUP_PROMPT = 'Help me set up Exomina for how I work and live. Before suggesting anything, check what Exomina actually offers (app_inspect overview) so you only propose things that exist here. Then show me a short, concrete setup for my situation: projects with instructions, reusable prompts, scheduled tasks, appearance, and a few facts worth remembering. Give each item one line on how it helps me and where I can change it later. Apply only the items I pick, through the normal review step. Do not turn on full access, R&D, extra spending or anything that sends messages on my behalf as part of setup.\n\nAbout me, my work and what I would like help with: ';
