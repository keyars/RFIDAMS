import { useEffect, useState } from 'react';
import { reader } from './index';
import type { ReaderStatus } from './types';

export function useReaderStatus(): ReaderStatus {
  const [status, setStatus] = useState(reader.status());
  useEffect(() => reader.subscribe(setStatus), []);
  return status;
}
