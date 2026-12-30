// grammY's optional node-fetch types are absent. We use its default transport only.
declare module 'node-fetch' {
  export default function fetch(url: string, options?: unknown): Promise<Response>;
}
