const requestDrainMs = 2000;
const shutdownDeadlineMs = 5000;

async function beforeDeadline(work, durationMs, timeoutValue) {
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(resolve, durationMs, timeoutValue); });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function trackActiveResponses(servers) {
  const responses = new Set();
  for (const server of servers) {
    server.on('request', (_req, res) => {
      responses.add(res);
      res.once('close', () => responses.delete(res));
    });
  }
  return responses;
}

async function drainAndFlush(servers, responses, provider) {
  const requestsDrained = Promise.all(servers.map((server) => (
    new Promise((resolve) => server.close(resolve))
  ))).then(() => (
    // A server close callback can run before its active responses emit close.
    Promise.all(Array.from(responses, (res) => new Promise((resolve) => res.once('close', resolve))))
  ));
  const drained = await beforeDeadline(requestsDrained.then(() => true), requestDrainMs, false);
  if (!drained) {
    console.error('API request drain did not complete; closing active connections');
    for (const server of servers) server.closeAllConnections();
    await requestsDrained;
  }
  await provider?.shutdown();
  return drained;
}

export function registerShutdown(servers, provider, runtime = process) {
  const openedServers = servers.filter(Boolean);
  const responses = trackActiveResponses(openedServers);
  runtime.once('SIGTERM', async () => {
    const completed = drainAndFlush(openedServers, responses, provider).catch(() => null);
    const drained = await beforeDeadline(completed, shutdownDeadlineMs, null);
    if (drained === null) console.error('API trace shutdown did not complete');
    runtime.exit(drained ? 0 : 1);
  });
}
