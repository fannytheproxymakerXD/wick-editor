const assert = require('assert');
const { once } = require('events');
const test = require('node:test');
const WebSocket = require('ws');
const { createCollaborationServer } = require('./collaboration');

async function startServer(t) {
  const server = createCollaborationServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const url = `ws://127.0.0.1:${address.port}/collaboration`;
  const clients = [];

  t.after(async () => {
    const closing = clients.filter(client => client.readyState !== WebSocket.CLOSED).map(client => {
      const closed = once(client, 'close');
      if (client.readyState === WebSocket.OPEN) {
        client.close();
      } else {
        client.terminate();
      }
      return closed;
    });
    await Promise.all(closing);
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  });

  function connect() {
    const client = new WebSocket(url);
    clients.push(client);
    return client;
  }

  return { connect };
}

function waitForMessage(socket, type) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.removeListener('message', onMessage);
      reject(new Error(`Timed out waiting for ${type}`));
    }, 2000);
    const onMessage = data => {
      const message = JSON.parse(data.toString());
      if (message.type === type) {
        clearTimeout(timeout);
        socket.removeListener('message', onMessage);
        resolve(message);
      }
    };
    socket.on('message', onMessage);
  });
}

function expectNoMessage(socket, type) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.removeListener('message', onMessage);
      resolve();
    }, 50);
    const onMessage = data => {
      const message = JSON.parse(data.toString());
      if (message.type === type) {
        clearTimeout(timeout);
        socket.removeListener('message', onMessage);
        reject(new Error(`Unexpected ${type} message`));
      }
    };
    socket.on('message', onMessage);
  });
}

function identity(type, overrides = {}) {
  return {
    type,
    name: 'Test Room',
    password: 'secret',
    displayName: 'Animator',
    color: '#8873f6',
    ...overrides,
  };
}

async function send(socket, message) {
  if (socket.readyState === WebSocket.CONNECTING) {
    await once(socket, 'open');
  }
  assert.equal(socket.readyState, WebSocket.OPEN);
  socket.send(JSON.stringify(message));
}

test('creates a room, joins with its password, and relays project updates', async t => {
  const { connect } = await startServer(t);
  const host = connect();
  const createdPromise = waitForMessage(host, 'created');
  await send(host, identity('create'));
  const created = await createdPromise;

  const guest = connect();
  const joinedPromise = waitForMessage(guest, 'joined');
  const hostMembersPromise = waitForMessage(host, 'members');
  await send(guest, identity('join', { displayName: 'Guest' }));
  const joined = await joinedPromise;

  assert.equal(joined.roomId, created.roomId);
  assert.equal(joined.members.length, 2);
  assert.equal((await hostMembersPromise).members.length, 2);

  const updatePromise = waitForMessage(guest, 'project_update');
  const ackPromise = waitForMessage(host, 'project_ack');
  const noHostEchoPromise = expectNoMessage(host, 'project_update');
  host.send(JSON.stringify({
    type: 'project_update',
    requestId: 1,
    projectFile: 'shared-animation',
  }));
  assert.equal((await updatePromise).projectFile, 'shared-animation');
  assert.equal((await ackPromise).revision, 1);
  await noHostEchoPromise;

  const guestUpdatePromise = waitForMessage(host, 'project_update');
  const guestAckPromise = waitForMessage(guest, 'project_ack');
  const noGuestEchoPromise = expectNoMessage(guest, 'project_update');
  guest.send(JSON.stringify({
    type: 'project_update',
    requestId: 2,
    projectFile: 'guest-animation',
  }));
  assert.equal((await guestUpdatePromise).projectFile, 'guest-animation');
  assert.equal((await guestAckPromise).revision, 2);
  await noGuestEchoPromise;

  const cursorPromise = waitForMessage(host, 'cursor');
  guest.send(JSON.stringify({
    type: 'cursor',
    cursor: { x: 120, y: 80, memberId: 'spoofed', color: '#ffffff' },
  }));
  const cursor = (await cursorPromise).cursor;
  assert.equal(cursor.memberId, joined.memberId);
  assert.equal(cursor.color, '#8873f6');
  assert.equal(cursor.x, 120);
});

test('rejects a join with the wrong password', async t => {
  const { connect } = await startServer(t);
  const host = connect();
  const createdPromise = waitForMessage(host, 'created');
  await send(host, identity('create'));
  await createdPromise;

  const guest = connect();
  const errorPromise = waitForMessage(guest, 'error');
  await send(guest, identity('join', { password: 'wrong' }));
  assert.match((await errorPromise).message, /password/i);
});

test('closes the room when its creator disconnects', async t => {
  const { connect } = await startServer(t);
  const host = connect();
  const createdPromise = waitForMessage(host, 'created');
  await send(host, identity('create'));
  await createdPromise;

  const guest = connect();
  const joinedPromise = waitForMessage(guest, 'joined');
  await send(guest, identity('join'));
  await joinedPromise;

  const closedPromise = waitForMessage(guest, 'room_closed');
  host.close();
  assert.match((await closedPromise).message, /creator/i);
});

test('limits rooms to five members and removes a guest who leaves', async t => {
  const { connect } = await startServer(t);
  const host = connect();
  const createdPromise = waitForMessage(host, 'created');
  await send(host, identity('create'));
  await createdPromise;

  const guests = [];
  for (let index = 0; index < 4; index += 1) {
    const guest = connect();
    const joinedPromise = waitForMessage(guest, 'joined');
    await send(guest, identity('join', { displayName: `Guest ${index}` }));
    await joinedPromise;
    guests.push(guest);
  }

  const fullGuest = connect();
  const fullErrorPromise = waitForMessage(fullGuest, 'error');
  await send(fullGuest, identity('join'));
  assert.match((await fullErrorPromise).message, /full/i);

  const membersPromise = waitForMessage(host, 'members');
  guests[0].send(JSON.stringify({ type: 'leave' }));
  assert.equal((await membersPromise).members.length, 4);
});
