import { invalid } from "../http/errors.ts";

/** TCP port zero is not a destination; an empty list deliberately denies every port. */
export function parseTcpPorts(value: unknown, field: string): number[] {
  if (!Array.isArray(value) || value.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw invalid({ [field]: "must be a list of integer ports from 1 to 65535" });
  }
  return value as number[];
}

export function parseProjectEgress(value: unknown): { tcp_ports: number[] } | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid({ egress: "must be null or an object with tcp_ports" });
  }
  return { tcp_ports: parseTcpPorts((value as Record<string, unknown>).tcp_ports, "egress.tcp_ports") };
}
