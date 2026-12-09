import { ArgumentsHost } from '@nestjs/common';
import { MulterError } from 'multer';
import { UploadExceptionFilter } from './upload-exception.filter';

describe('Multer error responses', () => {
  it.each([
    ['LIMIT_UNEXPECTED_FILE', 400], ['INVALID_FIELD_NAME', 400],
    ['STREAM_DESTROYED', 400], ['LIMIT_FIELD_COUNT', 400], ['LIMIT_FILE_SIZE', 413],
  ])('maps %s by code without depending on vendor message text', (code, statusCode) => {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const host = { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ArgumentsHost;
    const error = new MulterError(code as string);
    error.message = 'Vendor message may change and include a filename';
    new UploadExceptionFilter().catch(error, host);
    expect(response.status).toHaveBeenCalledWith(statusCode);
    expect(response.json).toHaveBeenCalledWith({ statusCode, message: expect.not.stringContaining('Vendor message') });
  });
});
