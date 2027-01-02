export function serializeBrowserAccess() {
  let available = Promise.resolve();
  return operation => {
    const running = available.then(operation);
    available = running.then(() => undefined, () => undefined);
    return running;
  };
}
