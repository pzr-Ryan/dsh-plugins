/** 统一的应用错误：code 给协议与界面分支，message 给用户看。 */
export class AppError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.detail = detail;
  }
}

export function toAppError(error, fallbackCode, fallbackMessage) {
  if (error instanceof AppError) return error;
  const message = error instanceof Error && error.message ? error.message : String(error ?? '');
  return new AppError(fallbackCode, fallbackMessage || message || fallbackCode, { cause: message });
}
