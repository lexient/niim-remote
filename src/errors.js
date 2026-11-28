export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class BadRequest extends HttpError {
  constructor(message) {
    super(400, message);
  }
}

export class Forbidden extends HttpError {
  constructor(message) {
    super(403, message);
  }
}

export class NotFound extends HttpError {
  constructor(message) {
    super(404, message);
  }
}

export class PayloadTooLarge extends HttpError {
  constructor(message) {
    super(413, message);
  }
}

export class PrinterError extends HttpError {
  constructor(message) {
    super(502, message);
  }
}

export class PrinterUnavailable extends HttpError {
  constructor(message) {
    super(503, message);
  }
}
