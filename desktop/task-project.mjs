// A schedule with no assigned project is valid. A missing assigned project must
// never be replaced implicitly with the default workspace.
export function taskProjectMissing(state, task) {
  return !!task?.projectId && !(state.projects || []).some(project => project.id === task.projectId);
}

export function assertTaskProject(state, task) {
  if (taskProjectMissing(state, task))
    throw Error('The task project is missing. Edit the scheduled task to choose an existing project or No project.');
}
