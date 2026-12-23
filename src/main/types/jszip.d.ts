declare module 'jszip' {
  interface JSZipObject {
    name: string
    dir: boolean
    async: (type: 'string' | 'nodebuffer') => Promise<string | Buffer>
  }

  interface JSZipGenerateOptions {
    type: 'nodebuffer'
    compression?: 'STORE' | 'DEFLATE'
    compressionOptions?: {
      level?: number
    }
  }

  interface JSZip {
    files: Record<string, JSZipObject>
    file: (path: string, data?: Buffer | string) => JSZipObject | JSZip | null
    generateAsync: (options: JSZipGenerateOptions) => Promise<Buffer>
  }

  interface JSZipStatic {
    new(): JSZip
    loadAsync: (data: Buffer) => Promise<JSZip>
  }

  const JSZip: JSZipStatic
  export default JSZip
}
