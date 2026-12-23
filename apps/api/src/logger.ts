// Only explicitly permitted fields can be written to application logs.
// Never pass passwords, cookies, request bodies or connection strings.
interface LogFields {
  requestId?: string;
  method?: string;
  statusCode?: number;
  durationMs?: number;
  code?: string;
}

export type LogLevel = 'info' | 'error';

export type LogWriter = (
  level: LogLevel,
  event: string,
  fields: LogFields,
) => void;

export const writeLog: LogWriter = (level, event, fields) => {
  // Pick individual fields rather than spreading an arbitrary object.
  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    requestId: fields.requestId,
    method: fields.method,
    statusCode: fields.statusCode,
    durationMs: fields.durationMs,
    code: fields.code,
  });

  if (level === 'error') {
    console.error(entry);
  } else {
    console.log(entry);
  }
};
