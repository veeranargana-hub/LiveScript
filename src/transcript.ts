export interface Segment {
  id: string;
  after?: string;
  paragraph?: number;
  text: string;
  revision: number;
  final: boolean;
}

export interface ProviderEvent {
  type: string;
  item_id?: string;
  previous_item_id?: string | null;
  delta?: string;
  transcript?: string;
  language?: string;
  languages?: Array<{ code: string }>;
}

export class Transcript {
  private segments = new Map<string, Segment>();

  reset(items: Segment[] = []) {
    this.segments.clear();
    for (const item of items) this.accept(item);
  }

  accept(item: Segment) {
    const current = this.segments.get(item.id);
    if (current && (item.revision <= current.revision || (current.final && (!item.final || item.text !== current.text)))) return;
    this.segments.set(item.id, item);
  }

  provider(event: ProviderEvent, paragraph?: number, committed = false): Segment | undefined {
    if (!event.item_id) return;
    const language = event.language ?? event.languages?.[0]?.code;
    if (language && language.toLowerCase() !== 'en' && !language.toLowerCase().startsWith('en-')) return;
    const previous = this.segments.get(event.item_id);
    const item = previous ?? { id: event.item_id, text: '', revision: 0, final: false };
    const next = { ...item, revision: item.revision + 1 };
    if (paragraph !== undefined && (committed || next.paragraph === undefined)) next.paragraph = paragraph;
    switch (event.type) {
      case 'input_audio_buffer.committed':
        next.after = event.previous_item_id ?? undefined;
        // A commit can arrive after an item completes. Ordering metadata still applies.
        this.segments.set(next.id, next);
        return next;
      case 'conversation.item.input_audio_transcription.delta':
        if (item.final || typeof event.delta !== 'string') return;
        next.text += event.delta;
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (item.final || typeof event.transcript !== 'string') return;
        next.text = event.transcript;
        next.final = true;
        break;
      default:
        return;
    }
    this.accept(next);
    return next;
  }

  ordered(): Segment[] {
    const ordered: Segment[] = [];
    const children = new Map<string | undefined, Segment[]>();
    const visited = new Set<string>();
    for (const item of this.segments.values()) {
      const parent = this.segments.has(item.after ?? '') ? item.after : undefined;
      const group = children.get(parent) ?? [];
      group.push(item);
      children.set(parent, group);
    }
    const add = (item: Segment) => {
      if (visited.has(item.id)) return;
      visited.add(item.id);
      ordered.push(item);
      children.get(item.id)?.forEach(add);
    };
    children.get(undefined)?.forEach(add);
    this.segments.forEach(add);
    return ordered;
  }
}
