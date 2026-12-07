// Автогенерация из shared/schema/*.schema.json (tools/gen-types.mjs). Не править руками.

export type Boundary = "in" | "out";
export type Effect = "ext" | "pure" | "read" | "write";
export type Kind = "port" | "ref";
export type PortType = "any" | "bool" | "list" | "num" | "record" | "stream" | "text";
export type PresetKind = "ai" | "boundary" | "const" | "group" | "html" | "lua" | "merge" | "note" | "op" | "source";
export type Role = "code" | "conf" | "data";
export type TaskStatus = "active" | "blocked" | "done" | "todo";

export interface Field {
  name: string;
  type: string;
  pk?: boolean;
  fk?: string;
}

export interface Port {
  id: string;
  name: string;
  type: PortType;
}

export interface Contract {
  in: Port[];
  out: Port[];
}

export interface Param {
  id: string;
  name: string;
  type: PortType;
  target: ParamTarget;
  value?: unknown;
}

export interface ParamTarget {
  node: string;
  field: string;
}

export interface Position {
  x: number;
  y: number;
}

export interface NodeContent {
  runtime?: string;
  entry?: string;
  note?: string;
  value?: unknown;
}

export interface NodeBehavior {
  effect?: Effect;
  deterministic?: boolean;
}

export interface NodeTask {
  status: TaskStatus;
  note?: string;
}

export interface NodeView {
  icon?: string;
  color?: string;
}

export interface EdgeEndpoint {
  node: string;
  port?: string;
}

export interface Edge {
  id: string;
  from: EdgeEndpoint;
  to: EdgeEndpoint;
  label?: string;
  kind?: Kind;
}

export interface Camera {
  x: number;
  y: number;
  k: number;
}

export interface LevelRef {
  id: string;
  name: string;
  parent: string | null;
  ownerNode?: string | null;
  atoms?: number;
}

export interface Preset {
  id: string;
  title: string;
  description: string;
  icon: string;
  color: string;
  effect: Effect;
  ports: PresetPorts;
  preset?: PresetKind;
  role?: Role;
  fields?: PresetField[];
}

export interface PresetPorts {
  in: number;
  out: number;
}

export interface PresetField {
  name: string;
  type: string;
  pk?: boolean;
  fk?: string;
}

export interface Node {
  id: string;
  title: string;
  preset: PresetKind;
  boundary?: Boundary;
  role?: Role;
  fields?: Field[];
  contract: Contract;
  params?: Param[];
  content?: NodeContent;
  behavior?: NodeBehavior;
  task?: NodeTask;
  view?: NodeView;
  childLevel?: string | null;
  position: Position;
}

export interface EdgesDoc {
  edges: Edge[];
}

export interface Level {
  id: string;
  name: string;
  parent?: string | null;
  ownerNode?: string | null;
  nodes: string[];
  camera?: Camera;
}

export interface Project {
  format: "uninode/1.0";
  id: string;
  name: string;
  rootLevel: string;
  levels: LevelRef[];
}

export interface Presets {
  format: "uninode-presets/1.0";
  presets: Preset[];
}
