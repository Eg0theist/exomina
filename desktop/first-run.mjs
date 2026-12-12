// Pure 60-second first-run state calculation.
// Zero Node built-ins so both desktop tests and renderer UI can import it directly.

export function firstRunSteps({ connections = [], workspace = '', conversations = [], dismissed = false } = {}) {
  const aiReady = (Array.isArray(connections) ? connections : []).some(
    c => !c?.checking && c?.available !== false && (c?.connected || c?.configured)
  );
  const folderReady = typeof workspace === 'string' && workspace.trim().length > 0;
  const taskDone = (Array.isArray(conversations) ? conversations : []).some(c =>
    !c?.private && (
      (Array.isArray(c?.messages) && c.messages.some(m => m?.role === 'assistant' && String(m.content || '').trim().length > 0)) ||
      (c?.hasUserMessages && (c?.messageCount || 0) >= 2)
    )
  );
  const steps = [
    {
      id: 'connect',
      number: 1,
      title: 'Connect one AI',
      done: aiReady,
      detail: aiReady ? 'Your AI account is ready.' : 'Sign in with ChatGPT, Claude, or another connection you already use.',
    },
    {
      id: 'folder',
      number: 2,
      title: 'Pick one folder',
      done: folderReady,
      detail: folderReady ? workspace : 'Choose a folder where Exomina can read and save project files.',
    },
    {
      id: 'task',
      number: 3,
      title: 'Finish one real task',
      done: taskDone,
      detail: taskDone ? 'First conversation completed.' : 'Try a real request in the box below, or fill a starter draft without sending.',
    },
    {
      id: 'tomorrow',
      number: 4,
      title: 'See where it lives tomorrow',
      done: dismissed || (aiReady && folderReady && taskDone),
      detail: 'Chats, Projects, Automations, and Memory stay organised locally for when you come back.',
    },
  ];
  const completedCount = steps.filter(s => s.done).length;
  const activeStep = steps.find(s => !s.done)?.id || 'tomorrow';
  const shouldShow = !dismissed && !(aiReady && folderReady && taskDone);
  return { steps, completedCount, total: steps.length, activeStep, shouldShow };
}
