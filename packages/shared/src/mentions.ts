// Fenced examples and review diffs are data, not instructions to notify people or run Agents.
export function messageMentions(content: string) {
  const names = new Set<string>()
  let fence = ''
  for (const line of content.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = ''
    } else if (marker) {
      fence = marker[1]
    } else {
      for (const match of line.matchAll(/(?:^|\s)@([a-zA-Z0-9_-]{2,32})/g)) names.add(match[1].toLowerCase())
    }
  }
  return names
}
