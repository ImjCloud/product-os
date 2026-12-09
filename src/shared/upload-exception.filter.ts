import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { MulterError } from 'multer';

/** Multer 2.4+ changed messages; use stable error codes with Nest 10. */
@Catch(MulterError)
export class UploadExceptionFilter implements ExceptionFilter<MulterError> {
  catch(error: MulterError, host: ArgumentsHost): void {
    const statusCode = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message = statusCode === 413 ? 'The uploaded file exceeds the size limit.'
      : error.code === 'LIMIT_UNEXPECTED_FILE' ? 'Upload one file using the file field.'
      : 'The upload contains invalid or excessive form data.';
    host.switchToHttp().getResponse().status(statusCode).json({ statusCode, message });
  }
}
