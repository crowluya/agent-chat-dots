export function readFlight<T>() {
  const flights = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>): Promise<T> => {
    const existing = flights.get(key);
    if (existing) return existing;
    const request = read();
    flights.set(key, request);
    const clear = () => {
      if (flights.get(key) === request) flights.delete(key);
    };
    request.then(clear, clear);
    return request;
  };
}
