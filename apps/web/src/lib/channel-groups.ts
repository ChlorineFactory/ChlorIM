import type { Channel, Workspace } from '@chiorim/shared'

// Never let a missing project silently assign its channels to another device.
export function channelsByProject(projects: Workspace[], channels: Channel[]) {
  const groups = new Map<string, Channel[]>(projects.map(project => [project.id, []]))
  const unassigned: Channel[] = []
  for (const room of channels) {
    if (room.type === 'dm' || room.archived_at) continue
    const group = room.workspace_id && groups.get(room.workspace_id)
    if (group) group.push(room)
    else unassigned.push(room)
  }
  return { groups, unassigned }
}
