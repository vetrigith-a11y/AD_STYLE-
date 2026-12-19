import net from "node:net";

export function normalizeDestination(host, port) {
  return `${String(host || "").trim().toLowerCase()}:${Number(port)}`;
}

export function encodeIpv4(host) {
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return Buffer.from(parts);
}

export function encodeIpv6(host) {
  if (!net.isIPv6(host)) return null;
  let normalized = host.toLowerCase();
  const ipv4Match = normalized.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (ipv4Match) {
    const ipv4 = encodeIpv4(ipv4Match[1]);
    if (!ipv4) return null;
    normalized = normalized.slice(0, normalized.length - ipv4Match[1].length)
      + ipv4.readUInt16BE(0).toString(16) + ":"
      + ipv4.readUInt16BE(2).toString(16);
  }
  let groups;
  if (normalized.includes("::")) {
    const halves = normalized.split("::");
    if (halves.length !== 2) return null;
    const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
    const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    groups = normalized.split(":");
  }
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
  const output = Buffer.alloc(16);
  groups.forEach((group, index) => output.writeUInt16BE(parseInt(group, 16), index * 2));
  return output;
}

function socketErrorCode(reply) {
  const messages = {
    1: "general SOCKS server failure",
    2: "connection not allowed",
    3: "network unreachable",
    4: "host unreachable",
    5: "connection refused",
    6: "TTL expired",
    7: "SOCKS command not supported",
    8: "address type not supported",
  };
  return messages[reply] || `unknown SOCKS error ${reply}`;
}

function readReply(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    let headerLength = 0;

    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      clearTimeout(timer);
    };
    const fail = (error) => {
      cleanup();
      socket.destroy(error);
      reject(error);
    };
    const onError = (error) => fail(error);
    const onClose = () => fail(new Error("SOCKS5 proxy closed the connection."));
    const timer = setTimeout(() => fail(new Error("SOCKS5 connection negotiation timed out.")), timeoutMs);

    const onData = (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > 300) {
        fail(new Error("SOCKS5 reply exceeded the protocol size limit."));
        return;
      }
      const response = Buffer.concat(chunks, size);
      if (response.length < 2) return;
      if (response[0] !== 0x05) {
        fail(new Error("Invalid SOCKS5 response version."));
        return;
      }
      if (!headerLength) {
        if (response.length < 4) return;
        headerLength = 4;
        if (response[3] === 0x01) headerLength += 6;
        else if (response[3] === 0x04) headerLength += 18;
        else if (response[3] === 0x03) headerLength += 1 + 2;
        else {
          fail(new Error("Invalid SOCKS5 reply address type."));
          return;
        }
        if (response[3] === 0x03 && response.length >= 5) headerLength = 5 + response[4] + 2;
      }
      if (response.length < headerLength) return;
      cleanup();
      if (response[1] !== 0x00) {
        const error = new Error(`SOCKS5 destination rejected: ${socketErrorCode(response[1])}.`);
        error.code = "SOCKS5_DESTINATION_REJECTED";
        socket.destroy(error);
        reject(error);
        return;
      }
      resolve(socket);
    };

    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

export function createSocks5Connector({
  proxyHost = "127.0.0.1",
  proxyPort = 1055,
  destinationHost,
  destinationPort,
  allowedDestinations,
  readiness,
  timeoutMs = 15_000,
}) {
  if (proxyHost !== "127.0.0.1") {
    throw new Error("Refusing to create SOCKS5 connector outside loopback.");
  }
  if (!net.isIP(destinationHost)) {
    throw new Error("SOCKS5 SQL destination must be an explicit IP address.");
  }
  if (!Number.isInteger(destinationPort) || destinationPort < 1 || destinationPort > 65535) {
    throw new Error("SOCKS5 SQL destination port is invalid.");
  }

  const allowed = new Set(
    (allowedDestinations instanceof Set ? [...allowedDestinations] : allowedDestinations || [])
      .map((value) => String(value).trim().toLowerCase()),
  );
  const destinationKey = normalizeDestination(destinationHost, destinationPort);
  if (!allowed.has(destinationKey)) {
    throw new Error("SOCKS5 SQL destination is not explicitly allowed.");
  }

  return function socks5Connector() {
    if (readiness?.assertReady) readiness.assertReady();
    else if (readiness?.isReady && !readiness.isReady()) {
      const error = new Error("Tailscale SOCKS5 networking is not ready.");
      error.code = "TAILSCALE_NOT_READY";
      throw error;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = net.createConnection({ host: proxyHost, port: proxyPort });
      const finishError = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      const onSocketClose = () => {
        const error = new Error("SOCKS5 proxy closed the connection.");
        error.code = "SOCKS5_SOCKET_CLOSED";
        finishError(error);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const error = new Error("SOCKS5 proxy connection timed out.");
        error.code = "SOCKS5_TIMEOUT";
        socket.destroy(error);
        reject(error);
      }, timeoutMs);

      socket.once("error", (error) => {
        finishError(error);
      });
      socket.once("close", onSocketClose);

      socket.once("connect", () => {
        socket.write(Buffer.from([0x05, 0x01, 0x00]));
      });

      let greetingReply = Buffer.alloc(0);
      const onGreetingData = (chunk) => {
        greetingReply = Buffer.concat([greetingReply, chunk]);
        if (greetingReply.length < 2) return;
        socket.off("data", onGreetingData);
        if (greetingReply.length !== 2 || greetingReply[0] !== 0x05 || greetingReply[1] !== 0x00) {
          settled = true;
          clearTimeout(timer);
          const error = new Error("Invalid SOCKS5 authentication response.");
          error.code = "SOCKS5_INVALID_RESPONSE";
          socket.destroy(error);
          reject(error);
          return;
        }

        const ipType = net.isIP(destinationHost);
        let request;
        if (ipType === 4) {
          const address = encodeIpv4(destinationHost);
          request = Buffer.alloc(10);
          request.set([0x05, 0x01, 0x00, 0x01], 0);
          address.copy(request, 4);
          request.writeUInt16BE(destinationPort, 8);
        } else {
          const address = encodeIpv6(destinationHost);
          if (!address) {
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            reject(new Error("Invalid IPv6 SQL destination."));
            return;
          }
          request = Buffer.alloc(22);
          request.set([0x05, 0x01, 0x00, 0x04], 0);
          address.copy(request, 4);
          request.writeUInt16BE(destinationPort, 20);
        }
        socket.write(request);

        readReply(socket, timeoutMs)
          .then((connectedSocket) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.off("close", onSocketClose);
            resolve(connectedSocket);
          })
          .catch((error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
          });
      };
      socket.on("data", onGreetingData);
    });
  };
}
