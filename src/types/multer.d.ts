declare module 'multer' {
  export class MulterError extends Error {
    constructor(code: string, field?: string);
    code: string;
    field?: string;
    filename?: string;
  }
  export interface Options {
    dest?: string;
    storage?: unknown;
    limits?: { fileSize?: number; files?: number; [key: string]: unknown };
    fileFilter?: (...args: any[]) => void;
    preservePath?: boolean;
    [key: string]: unknown;
  }
}
