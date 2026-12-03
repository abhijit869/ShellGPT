declare module 'semver' {
  const semver: {
    coerce(version: string): { version: string } | null;
    gte(v1: string | { version: string }, v2: string | { version: string }): boolean;
    lt(v1: string | { version: string }, v2: string | { version: string }): boolean;
    valid(version: string): string | null;
  };
  export default semver;
}

declare module 'write-file-atomic' {
  interface WriteOptions {
    mode?: number;
    chown?: { uid: number; gid: number };
    encoding?: BufferEncoding;
    tmpfileCreated?: (tmpfile: string) => void;
  }
  function writeFileAtomic(
    filename: string,
    data: string | Uint8Array,
    options?: WriteOptions,
  ): Promise<void>;
  namespace writeFileAtomic {
    function sync(filename: string, data: string | Uint8Array, options?: WriteOptions): void;
  }
  export default writeFileAtomic;
}
