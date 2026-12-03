// packages/memory/memory-sqlite/src/index.ts
import { randomUUID } from "node:crypto";

// vendor/cosmokit/src/misc.ts
function isNullable(value) {
  return value === null || value === void 0;
}
function isPlainObject(data) {
  return data && typeof data === "object" && !Array.isArray(data);
}
function filterKeys(object, filter) {
  return Object.fromEntries(Object.entries(object).filter(([key, value]) => filter(key, value)));
}
function mapValues(object, transform) {
  return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, transform(value, key)]));
}
function pick(source, keys, forced) {
  if (!keys) return { ...source };
  const result = {};
  for (const key of keys) {
    if (forced || source[key] !== void 0) result[key] = source[key];
  }
  return result;
}

// vendor/cosmokit/src/volatile.ts
var write = /* @__PURE__ */ Symbol.for("cosmokit.volatile.write");
function snapshot(value, ancestors = /* @__PURE__ */ new Set()) {
  if (typeof value === "function") throw new TypeError("volatile config cannot contain functions");
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) throw new TypeError("volatile config cannot contain cycles");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return Object.freeze(value.map((item) => snapshot(item, ancestors)));
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new TypeError("volatile config objects must be plain objects or arrays");
    }
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, ancestors)])));
  } finally {
    ancestors.delete(value);
  }
}
function createVolatile(value) {
  let current = snapshot(value);
  return Object.freeze({
    get: () => current,
    [write]: (value2) => {
      current = value2;
    }
  });
}
function isVolatile(value) {
  return typeof value === "object" && value !== null && write in value;
}

// vendor/cosmokit/src/types.ts
function is(type, value) {
  if (arguments.length === 1) return (value2) => is(type, value2);
  return type in globalThis && value instanceof globalThis[type] || Object.prototype.toString.call(value).slice(8, -1) === type;
}
function isArrayBufferLike(value) {
  return is("ArrayBuffer", value) || is("SharedArrayBuffer", value);
}
function isArrayBufferSource(value) {
  return isArrayBufferLike(value) || ArrayBuffer.isView(value);
}
var Binary;
((Binary2) => {
  Binary2.is = isArrayBufferLike;
  Binary2.isSource = isArrayBufferSource;
  function fromSource(source) {
    if (ArrayBuffer.isView(source)) {
      return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
    } else {
      return source;
    }
  }
  Binary2.fromSource = fromSource;
  function toBase64(source) {
    source = fromSource(source);
    if (typeof Buffer !== "undefined") {
      return Buffer.from(source).toString("base64");
    }
    let binary = "";
    const bytes = new Uint8Array(source);
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
  Binary2.toBase64 = toBase64;
  function fromBase64(source) {
    if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "base64"));
    return Uint8Array.from(atob(source), (c) => c.charCodeAt(0));
  }
  Binary2.fromBase64 = fromBase64;
  function toHex(source) {
    source = fromSource(source);
    if (typeof Buffer !== "undefined") return Buffer.from(source).toString("hex");
    return Array.from(new Uint8Array(source), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  Binary2.toHex = toHex;
  function fromHex(source) {
    if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "hex"));
    const hex = source.length % 2 === 0 ? source : source.slice(0, source.length - 1);
    const buffer = [];
    for (let i = 0; i < hex.length; i += 2) {
      buffer.push(parseInt(`${hex[i]}${hex[i + 1]}`, 16));
    }
    return Uint8Array.from(buffer).buffer;
  }
  Binary2.fromHex = fromHex;
})(Binary || (Binary = {}));
var base64ToArrayBuffer = Binary.fromBase64;
var arrayBufferToBase64 = Binary.toBase64;
var hexToArrayBuffer = Binary.fromHex;
var arrayBufferToHex = Binary.toHex;
function clone(source, refs = /* @__PURE__ */ new Map()) {
  if (!source || typeof source !== "object") return source;
  if (is("Date", source)) return new Date(source.valueOf());
  if (is("RegExp", source)) return new RegExp(source.source, source.flags);
  if (isArrayBufferLike(source)) return source.slice(0);
  if (ArrayBuffer.isView(source)) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
  const cached = refs.get(source);
  if (cached) return cached;
  if (Array.isArray(source)) {
    const result2 = [];
    refs.set(source, result2);
    source.forEach((value, index) => {
      result2[index] = Reflect.apply(clone, null, [value, refs]);
    });
    return result2;
  }
  const result = Object.create(Object.getPrototypeOf(source));
  refs.set(source, result);
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = { ...Reflect.getOwnPropertyDescriptor(source, key) };
    if ("value" in descriptor) {
      descriptor.value = Reflect.apply(clone, null, [descriptor.value, refs]);
    }
    Reflect.defineProperty(result, key, descriptor);
  }
  return result;
}
function deepEqual(a, b, strict) {
  const ancestors = /* @__PURE__ */ new Set();
  function compare(a2, b2) {
    if (a2 === b2) return true;
    if (isVolatile(a2) || isVolatile(b2)) return isVolatile(a2) && isVolatile(b2);
    if (!strict && isNullable(a2) && isNullable(b2)) return true;
    if (typeof a2 !== typeof b2 || typeof a2 !== "object" || !a2 || !b2) return false;
    if (ancestors.has(a2)) return false;
    function check(test, then) {
      return test(a2) ? test(b2) ? then(a2, b2) : false : test(b2) ? false : void 0;
    }
    ancestors.add(a2);
    try {
      return check(Array.isArray, (a3, b3) => {
        if (a3.length !== b3.length) return false;
        for (let index = 0; index < a3.length; index++) {
          if (!compare(a3[index], b3[index])) return false;
        }
        return true;
      }) ?? check(is("Date"), (a3, b3) => a3.valueOf() === b3.valueOf()) ?? check(is("URL"), (a3, b3) => a3.href === b3.href) ?? check(is("RegExp"), (a3, b3) => a3.source === b3.source && a3.flags === b3.flags) ?? check(isArrayBufferLike, (a3, b3) => {
        if (a3.byteLength !== b3.byteLength) return false;
        const viewA = new Uint8Array(a3);
        const viewB = new Uint8Array(b3);
        for (let i = 0; i < viewA.length; i++) {
          if (viewA[i] !== viewB[i]) return false;
        }
        return true;
      }) ?? ((!strict || [a2, b2].every((value) => Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) && Object.keys({ ...a2, ...b2 }).every((key) => compare(a2[key], b2[key])));
    } finally {
      ancestors.delete(a2);
    }
  }
  return compare(a, b);
}

// vendor/cosmokit/src/time.ts
var Time;
((Time2) => {
  Time2.millisecond = 1;
  Time2.second = 1e3;
  Time2.minute = Time2.second * 60;
  Time2.hour = Time2.minute * 60;
  Time2.day = Time2.hour * 24;
  Time2.week = Time2.day * 7;
  let timezoneOffset = (/* @__PURE__ */ new Date()).getTimezoneOffset();
  function setTimezoneOffset(offset) {
    timezoneOffset = offset;
  }
  Time2.setTimezoneOffset = setTimezoneOffset;
  function getTimezoneOffset() {
    return timezoneOffset;
  }
  Time2.getTimezoneOffset = getTimezoneOffset;
  function getDateNumber(date2 = /* @__PURE__ */ new Date(), offset) {
    if (typeof date2 === "number") date2 = new Date(date2);
    if (offset === void 0) offset = timezoneOffset;
    return Math.floor((date2.valueOf() / Time2.minute - offset) / 1440);
  }
  Time2.getDateNumber = getDateNumber;
  function fromDateNumber(value, offset) {
    const date2 = new Date(value * Time2.day);
    if (offset === void 0) offset = timezoneOffset;
    return new Date(+date2 + offset * Time2.minute);
  }
  Time2.fromDateNumber = fromDateNumber;
  const numeric = /\d+(?:\.\d+)?/.source;
  const timeRegExp = new RegExp(`^${[
    "w(?:eek(?:s)?)?",
    "d(?:ay(?:s)?)?",
    "h(?:our(?:s)?)?",
    "m(?:in(?:ute)?(?:s)?)?",
    "s(?:ec(?:ond)?(?:s)?)?"
  ].map((unit) => `(${numeric}${unit})?`).join("")}$`);
  function parseTime(source) {
    const capture = timeRegExp.exec(source);
    if (!capture) return 0;
    return (parseFloat(capture[1]) * Time2.week || 0) + (parseFloat(capture[2]) * Time2.day || 0) + (parseFloat(capture[3]) * Time2.hour || 0) + (parseFloat(capture[4]) * Time2.minute || 0) + (parseFloat(capture[5]) * Time2.second || 0);
  }
  Time2.parseTime = parseTime;
  function parseDate(date2) {
    const parsed = parseTime(date2);
    if (parsed) {
      date2 = Date.now() + parsed;
    } else if (/^\d{1,2}(:\d{1,2}){1,2}$/.test(date2)) {
      date2 = `${(/* @__PURE__ */ new Date()).toLocaleDateString()}-${date2}`;
    } else if (/^\d{1,2}-\d{1,2}-\d{1,2}(:\d{1,2}){1,2}$/.test(date2)) {
      date2 = `${(/* @__PURE__ */ new Date()).getFullYear()}-${date2}`;
    }
    return date2 ? new Date(date2) : /* @__PURE__ */ new Date();
  }
  Time2.parseDate = parseDate;
  function format(ms) {
    const abs = Math.abs(ms);
    if (abs >= Time2.day - Time2.hour / 2) {
      return Math.round(ms / Time2.day) + "d";
    } else if (abs >= Time2.hour - Time2.minute / 2) {
      return Math.round(ms / Time2.hour) + "h";
    } else if (abs >= Time2.minute - Time2.second / 2) {
      return Math.round(ms / Time2.minute) + "m";
    } else if (abs >= Time2.second) {
      return Math.round(ms / Time2.second) + "s";
    }
    return ms + "ms";
  }
  Time2.format = format;
  function toDigits(source, length = 2) {
    return source.toString().padStart(length, "0");
  }
  Time2.toDigits = toDigits;
  function template(template2, time = /* @__PURE__ */ new Date()) {
    return template2.replace("yyyy", time.getFullYear().toString()).replace("yy", time.getFullYear().toString().slice(2)).replace("MM", toDigits(time.getMonth() + 1)).replace("dd", toDigits(time.getDate())).replace("hh", toDigits(time.getHours())).replace("mm", toDigits(time.getMinutes())).replace("ss", toDigits(time.getSeconds())).replace("SSS", toDigits(time.getMilliseconds(), 3));
  }
  Time2.template = template;
})(Time || (Time = {}));

// vendor/schemastery/src/index.ts
var kSchema = /* @__PURE__ */ Symbol.for("schemastery");
var kValidationError = /* @__PURE__ */ Symbol.for("ValidationError");
globalThis.__schemastery_index__ ??= 0;
globalThis.__schemastery_refs__ = void 0;
var ValidationError = class extends TypeError {
  constructor(message, options) {
    let prefix = "$";
    for (const segment of options.path || []) {
      if (typeof segment === "string") {
        prefix += "." + segment;
      } else if (typeof segment === "number") {
        prefix += "[" + segment + "]";
      } else if (typeof segment === "symbol") {
        prefix += `[Symbol(${segment.toString()})]`;
      }
    }
    if (prefix.startsWith(".")) prefix = prefix.slice(1);
    super((prefix === "$" ? "" : `${prefix} `) + message);
    this.options = options;
  }
  options;
  name = "ValidationError";
  static is(error) {
    return !!error?.[kValidationError];
  }
};
Object.defineProperty(ValidationError.prototype, kValidationError, {
  value: true
});
var Schema = function(options) {
  const schema = function(data, options2 = {}) {
    return Schema.resolve(data, schema, options2)[0];
  };
  if (options.refs) {
    const refs = mapValues(options.refs, (options2) => new Schema(options2));
    const getRef = (uid) => refs[uid];
    for (const key in refs) {
      const options2 = refs[key];
      options2.sKey = getRef(options2.sKey);
      options2.inner = getRef(options2.inner);
      options2.list = options2.list && options2.list.map(getRef);
      options2.dict = options2.dict && mapValues(options2.dict, getRef);
    }
    return refs[options.uid];
  }
  Object.assign(schema, options);
  if (typeof schema.callback === "string") {
    try {
      schema.callback = new Function("return " + schema.callback)();
    } catch {
    }
  }
  Object.defineProperty(schema, "uid", { value: globalThis.__schemastery_index__++ });
  Object.setPrototypeOf(schema, Schema.prototype);
  schema.meta ||= {};
  schema.toString = schema.toString.bind(schema);
  return schema;
};
Schema.prototype = Object.create(Function.prototype);
Schema.prototype[kSchema] = true;
Object.defineProperty(Schema.prototype, "~standard", {
  get() {
    return {
      version: 1,
      vendor: "schemastery",
      validate: (value) => {
        try {
          return { value: Schema.resolve(value, this, {})[0] };
        } catch (error) {
          if (ValidationError.is(error)) {
            return { issues: [{ message: error.message, path: error.options.path }] };
          }
          throw error;
        }
      }
    };
  }
});
Schema.ValidationError = ValidationError;
Schema.prototype.toJSON = function toJSON() {
  if (globalThis.__schemastery_refs__) {
    globalThis.__schemastery_refs__[this.uid] ??= JSON.parse(JSON.stringify({ ...this }));
    return this.uid;
  }
  globalThis.__schemastery_refs__ = { [this.uid]: { ...this } };
  globalThis.__schemastery_refs__[this.uid] = JSON.parse(JSON.stringify({ ...this }));
  const result = { uid: this.uid, refs: globalThis.__schemastery_refs__ };
  globalThis.__schemastery_refs__ = void 0;
  return result;
};
Schema.prototype.set = function set(key, value) {
  this.dict[key] = value;
  return this;
};
Schema.prototype.push = function push(value) {
  this.list.push(value);
  return this;
};
function mergeDesc(original, messages) {
  const result = typeof original === "string" ? { "": original } : { ...original };
  for (const locale in messages) {
    const value = messages[locale];
    if (value?.$description || value?.$desc) {
      result[locale] = value.$description || value.$desc;
    } else if (typeof value === "string") {
      result[locale] = value;
    }
  }
  return result;
}
function getInner(value) {
  return value?.$value ?? value?.$inner;
}
function extractKeys(data) {
  return filterKeys(data ?? {}, (key) => !key.startsWith("$"));
}
Schema.prototype.i18n = function i18n(messages) {
  const schema = Schema(this);
  const desc = mergeDesc(schema.meta.description, messages);
  if (Object.keys(desc).length) schema.meta.description = desc;
  if (schema.dict) {
    schema.dict = mapValues(schema.dict, (inner, key) => {
      return inner.i18n(mapValues(messages, (data) => getInner(data)?.[key] ?? data?.[key]));
    });
  }
  if (schema.list) {
    schema.list = schema.list.map((inner, index) => {
      return inner.i18n(mapValues(messages, (data = {}) => {
        if (Array.isArray(getInner(data))) return getInner(data)[index];
        if (Array.isArray(data)) return data[index];
        return extractKeys(data);
      }));
    });
  }
  if (schema.inner) {
    schema.inner = schema.inner.i18n(mapValues(messages, (data) => {
      if (getInner(data)) return getInner(data);
      return extractKeys(data);
    }));
  }
  if (schema.sKey) {
    schema.sKey = schema.sKey.i18n(mapValues(messages, (data) => data?.$key));
  }
  return schema;
};
Schema.prototype.extra = function extra(key, value) {
  const schema = Schema(this);
  schema.meta = { ...schema.meta, [key]: value };
  return schema;
};
for (const key of ["required", "disabled", "collapse", "hidden", "loose"]) {
  Object.assign(Schema.prototype, {
    [key](value = true) {
      const schema = Schema(this);
      schema.meta = { ...schema.meta, [key]: value };
      return schema;
    }
  });
}
Schema.prototype.deprecated = function deprecated() {
  const schema = Schema(this);
  schema.meta.badges ||= [];
  schema.meta.badges.push({ text: "deprecated", type: "danger" });
  return schema;
};
Schema.prototype.experimental = function experimental() {
  const schema = Schema(this);
  schema.meta.badges ||= [];
  schema.meta.badges.push({ text: "experimental", type: "warning" });
  return schema;
};
Schema.prototype.pattern = function pattern(regexp) {
  const schema = Schema(this);
  const pattern2 = pick(regexp, ["source", "flags"]);
  schema.meta = { ...schema.meta, pattern: pattern2 };
  return schema;
};
Schema.prototype.simplify = function simplify(value) {
  if (isVolatile(value)) value = value.get();
  if (deepEqual(value, this.meta.default, this.type === "dict")) return null;
  if (isNullable(value)) return value;
  if (this.type === "object" || this.type === "dict") {
    const result = {};
    for (const key in value) {
      const schema = this.type === "object" ? this.dict[key] : this.inner;
      const item = schema?.simplify(value[key]);
      if (this.type === "dict" || !isNullable(item)) result[key] = item;
    }
    if (deepEqual(result, this.meta.default, this.type === "dict")) return null;
    return result;
  } else if (this.type === "array" || this.type === "tuple") {
    const result = [];
    value.forEach((value2, index) => {
      const schema = this.type === "array" ? this.inner : this.list[index];
      const item = schema ? schema.simplify(value2) : value2;
      result.push(item);
    });
    return result;
  } else if (this.type === "intersect") {
    const result = {};
    for (const item of this.list) {
      Object.assign(result, item.simplify(value));
    }
    return result;
  } else if (this.type === "union") {
    for (const schema of this.list) {
      try {
        Schema.resolve(value, schema, {});
        return schema.simplify(value);
      } catch {
      }
    }
  }
  return value;
};
Schema.prototype.toString = function toString(inline) {
  return formatters[this.type]?.(this, inline) ?? `Schema<${this.type}>`;
};
Schema.prototype.role = function role(role, extra2) {
  const schema = Schema(this);
  schema.meta = { ...schema.meta, role, extra: extra2 };
  return schema;
};
for (const key of ["default", "link", "comment", "description", "max", "min", "step"]) {
  Object.assign(Schema.prototype, {
    [key](value) {
      const schema = Schema(this);
      schema.meta = { ...schema.meta, [key]: value };
      return schema;
    }
  });
}
Schema.prototype.volatile = function volatile() {
  if (this.meta.volatile) throw new TypeError("volatile schema is already wrapped");
  return this.extra("volatile", true);
};
var resolvers = {};
var checkedVolatile = /* @__PURE__ */ Symbol("checked-volatile-schema");
function validateVolatileSchema(schema, path = [], blocked = false, seen = /* @__PURE__ */ new Map()) {
  const states = seen.get(schema) ?? /* @__PURE__ */ new Set();
  if (states.has(blocked)) return;
  states.add(blocked);
  seen.set(schema, states);
  if (schema.meta?.volatile && blocked) {
    throw new ValidationError("volatile fields require a fixed object path without an enclosing volatile field", { path });
  }
  const nested = blocked || !!schema.meta?.volatile;
  if (schema.dict) {
    for (const [key, child] of Object.entries(schema.dict)) validateVolatileSchema(child, [...path, key], nested, seen);
  }
  if (schema.sKey) validateVolatileSchema(schema.sKey, [...path, "<key>"], true, seen);
  if (schema.inner && (schema.type !== "lazy" || schema.inner[kSchema])) {
    validateVolatileSchema(schema.inner, [...path, "*"], true, seen);
  }
  if (schema.list) {
    for (let index = 0; index < schema.list.length; index++) {
      validateVolatileSchema(schema.list[index], [...path, String(index)], true, seen);
    }
  }
}
Schema.extend = function extend(type, resolve3) {
  resolvers[type] = resolve3;
};
Schema.resolve = function resolve(data, schema, options = {}, strict = false) {
  if (!schema) return [data];
  if (!options[checkedVolatile]) {
    validateVolatileSchema(schema, options.path);
    options = { ...options, [checkedVolatile]: true };
  }
  if (schema.meta?.volatile) {
    const inner = Schema(schema);
    inner.meta = { ...schema.meta, volatile: false };
    const [value, adapted] = Schema.resolve(data, inner, options, strict);
    try {
      return [createVolatile(value), adapted];
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : String(error), options);
    }
  }
  if (options.ignore?.(data, schema)) return [data];
  if (isNullable(data) && schema.type !== "lazy") {
    if (schema.meta.required) throw new ValidationError(`missing required value`, options);
    let current = schema;
    let fallback = schema.meta.default;
    while (current?.type === "intersect" && isNullable(fallback)) {
      current = current.list[0];
      fallback = current?.meta.default;
    }
    if (isNullable(fallback)) return [data];
    data = clone(fallback);
  }
  const callback = resolvers[schema.type];
  if (!callback) throw new ValidationError(`unsupported type "${schema.type}"`, options);
  try {
    return callback(data, schema, options, strict);
  } catch (error) {
    if (!schema.meta.loose) throw error;
    return [schema.meta.default];
  }
};
Schema.from = function from(source) {
  if (isNullable(source)) {
    return Schema.any();
  } else if (["string", "number", "boolean"].includes(typeof source)) {
    return Schema.const(source).required();
  } else if (source[kSchema]) {
    return source;
  } else if (typeof source === "function") {
    switch (source) {
      case String:
        return Schema.string().required();
      case Number:
        return Schema.number().required();
      case Boolean:
        return Schema.boolean().required();
      case Function:
        return Schema.function().required();
      default:
        return Schema.is(source).required();
    }
  } else {
    throw new TypeError(`cannot infer schema from ${source}`);
  }
};
Schema.lazy = function lazy(builder) {
  const toJSON2 = () => {
    if (!schema.inner[kSchema]) {
      schema.inner = schema.builder();
      schema.inner.meta = { ...schema.meta, ...schema.inner.meta };
    }
    return schema.inner.toJSON();
  };
  const schema = new Schema({ type: "lazy", builder, inner: { toJSON: toJSON2 } });
  return schema;
};
Schema.natural = function natural() {
  return Schema.number().step(1).min(0);
};
Schema.percent = function percent() {
  return Schema.number().step(0.01).min(0).max(1).role("slider");
};
Schema.date = function date() {
  return Schema.union([
    Schema.is(Date),
    Schema.transform(Schema.string().role("datetime"), (value, options) => {
      const date2 = new Date(value);
      if (isNaN(+date2)) throw new ValidationError(`invalid date "${value}"`, options);
      return date2;
    }, true)
  ]);
};
Schema.regExp = function regExp(flag = "") {
  return Schema.union([
    Schema.is(RegExp),
    Schema.transform(Schema.string().role("regexp", { flag }), (value, options) => {
      try {
        return new RegExp(value, flag);
      } catch (e) {
        throw new ValidationError(e.message, options);
      }
    }, true)
  ]);
};
Schema.arrayBuffer = function arrayBuffer(encoding) {
  return Schema.union([
    Schema.is(ArrayBuffer),
    Schema.is(SharedArrayBuffer),
    Schema.transform(Schema.any(), (value, options) => {
      if (Binary.isSource(value)) return Binary.fromSource(value);
      throw new ValidationError(`expected ArrayBufferSource but got ${value}`, options);
    }, true),
    ...encoding ? [Schema.transform(Schema.string(), (value, options) => {
      try {
        return encoding === "base64" ? Binary.fromBase64(value) : Binary.fromHex(value);
      } catch (e) {
        throw new ValidationError(e.message, options);
      }
    }, true)] : []
  ]);
};
Schema.extend("lazy", (data, schema, options, strict) => {
  if (!schema.inner[kSchema]) {
    schema.inner = schema.builder();
    schema.inner.meta = { ...schema.meta, ...schema.inner.meta };
    validateVolatileSchema(schema.inner, options.path, true);
  }
  return Schema.resolve(data, schema.inner, options, strict);
});
Schema.extend("any", (data) => {
  return [data];
});
Schema.extend("never", (data, _, options) => {
  throw new ValidationError(`expected nullable but got ${data}`, options);
});
Schema.extend("const", (data, { value }, options) => {
  if (deepEqual(data, value)) return [value];
  throw new ValidationError(`expected ${value} but got ${data}`, options);
});
function checkWithinRange(data, meta, description, options, skipMin = false) {
  const { max = Infinity, min = -Infinity } = meta;
  if (data > max) throw new ValidationError(`expected ${description} <= ${max} but got ${data}`, options);
  if (data < min && !skipMin) throw new ValidationError(`expected ${description} >= ${min} but got ${data}`, options);
}
Schema.extend("string", (data, { meta }, options) => {
  if (typeof data !== "string") throw new ValidationError(`expected string but got ${data}`, options);
  if (meta.pattern) {
    const regexp = new RegExp(meta.pattern.source, meta.pattern.flags);
    if (!regexp.test(data)) throw new ValidationError(`expect string to match regexp ${regexp}`, options);
  }
  checkWithinRange(data.length, meta, "string length", options);
  return [data];
});
function decimalShift(data, digits) {
  const str = data.toString();
  if (str.includes("e")) return data * Math.pow(10, digits);
  const index = str.indexOf(".");
  if (index === -1) return data * Math.pow(10, digits);
  const frac = str.slice(index + 1);
  const integer = str.slice(0, index);
  if (frac.length <= digits) return +(integer + frac.padEnd(digits, "0"));
  return +(integer + frac.slice(0, digits) + "." + frac.slice(digits));
}
function isMultipleOf(data, min, step) {
  step = Math.abs(step);
  if (!/^\d+\.\d+$/.test(step.toString())) {
    return (data - min) % step === 0;
  }
  const index = step.toString().indexOf(".");
  const digits = step.toString().slice(index + 1).length;
  return Math.abs(decimalShift(data, digits) - decimalShift(min, digits)) % decimalShift(step, digits) === 0;
}
Schema.extend("number", (data, { meta }, options) => {
  if (typeof data !== "number") throw new ValidationError(`expected number but got ${data}`, options);
  checkWithinRange(data, meta, "number", options);
  const { step } = meta;
  if (step && !isMultipleOf(data, meta.min ?? 0, step)) {
    throw new ValidationError(`expected number multiple of ${step} but got ${data}`, options);
  }
  return [data];
});
Schema.extend("boolean", (data, _, options) => {
  if (typeof data === "boolean") return [data];
  throw new ValidationError(`expected boolean but got ${data}`, options);
});
Schema.extend("bitset", (data, { bits, meta }, options) => {
  let value = 0, keys = [];
  if (typeof data === "number") {
    value = data;
    for (const key in bits) {
      if (data & bits[key]) {
        keys.push(key);
      }
    }
  } else if (Array.isArray(data)) {
    keys = data;
    for (const key of keys) {
      if (typeof key !== "string") throw new ValidationError(`expected string but got ${key}`, options);
      if (key in bits) value |= bits[key];
    }
  } else {
    throw new ValidationError(`expected number or array but got ${data}`, options);
  }
  if (value === meta.default) return [value];
  return [value, keys];
});
Schema.extend("function", (data, _, options) => {
  if (typeof data === "function") return [data];
  throw new ValidationError(`expected function but got ${data}`, options);
});
Schema.extend("is", (data, { constructor }, options) => {
  if (typeof constructor === "function") {
    if (data instanceof constructor) return [data];
    throw new ValidationError(`expected ${constructor.name} but got ${data}`, options);
  } else {
    if (isNullable(data)) {
      throw new ValidationError(`expected ${constructor} but got ${data}`, options);
    }
    let prototype = Object.getPrototypeOf(data);
    while (prototype) {
      if (prototype.constructor?.name === constructor) return [data];
      prototype = Object.getPrototypeOf(prototype);
    }
    throw new ValidationError(`expected ${constructor} but got ${data}`, options);
  }
});
function property(data, key, schema, options) {
  try {
    const [value, adapted] = Schema.resolve(data[key], schema, {
      ...options,
      path: [...options.path || [], key]
    });
    if (adapted !== void 0) data[key] = adapted;
    return value;
  } catch (e) {
    if (!options?.autofix) throw e;
    delete data[key];
    return schema.meta.volatile ? createVolatile(schema.meta.default) : schema.meta.default;
  }
}
Schema.extend("array", (data, { inner, meta }, options) => {
  if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
  checkWithinRange(data.length, meta, "array length", options, !isNullable(inner.meta.default));
  return [data.map((_, index) => property(data, index, inner, options))];
});
Schema.extend("dict", (data, { inner, sKey }, options, strict) => {
  if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
  const result = {};
  for (const key in data) {
    let rKey;
    try {
      rKey = Schema.resolve(key, sKey, options)[0];
    } catch (error) {
      if (strict) continue;
      throw error;
    }
    result[rKey] = property(data, key, inner, options);
    data[rKey] = data[key];
    if (key !== rKey) delete data[key];
  }
  return [result];
});
Schema.extend("tuple", (data, { list }, options, strict) => {
  if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
  const result = list.map((inner, index) => property(data, index, inner, options));
  if (strict) return [result];
  result.push(...data.slice(list.length));
  return [result];
});
function merge(result, data) {
  for (const key in data) {
    if (key in result) continue;
    result[key] = data[key];
  }
}
Schema.extend("object", (data, { dict }, options, strict) => {
  if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
  const result = {};
  for (const key in dict) {
    const value = property(data, key, dict[key], options);
    if (!isNullable(value) || key in data) {
      result[key] = value;
    }
  }
  if (!strict) merge(result, data);
  return [result];
});
Schema.extend("union", (data, { list, toString: toString2 }, options, strict) => {
  const messages = [];
  for (const inner of list) {
    try {
      return Schema.resolve(data, inner, options, strict);
    } catch (error) {
      messages.push(error);
    }
  }
  throw new ValidationError(`expected ${toString2()} but got ${JSON.stringify(data)}`, options);
});
Schema.extend("intersect", (data, { list, toString: toString2 }, options, strict) => {
  if (!list.length) return [data];
  let result;
  for (const inner of list) {
    const value = Schema.resolve(data, inner, options, true)[0];
    if (isNullable(value)) continue;
    if (isNullable(result)) {
      result = value;
    } else if (typeof result !== typeof value) {
      throw new ValidationError(`expected ${toString2()} but got ${JSON.stringify(data)}`, options);
    } else if (typeof value === "object") {
      merge(result ??= {}, value);
    } else if (result !== value) {
      throw new ValidationError(`expected ${toString2()} but got ${JSON.stringify(data)}`, options);
    }
  }
  if (!strict && isPlainObject(data)) merge(result, data);
  return [result];
});
Schema.extend("transform", (data, { inner, callback, preserve }, options) => {
  const [result, adapted = data] = Schema.resolve(data, inner, options, true);
  if (preserve) {
    return [callback(result)];
  } else {
    return [callback(result), callback(adapted)];
  }
});
var formatters = {};
function defineMethod(name2, keys, format) {
  formatters[name2] = format;
  Object.assign(Schema, {
    [name2](...args) {
      const schema = new Schema({ type: name2 });
      keys.forEach((key, index) => {
        switch (key) {
          case "sKey":
            schema.sKey = args[index] ?? Schema.string();
            break;
          case "inner":
            schema.inner = Schema.from(args[index]);
            break;
          case "list":
            schema.list = args[index].map(Schema.from);
            break;
          case "dict":
            schema.dict = mapValues(args[index], Schema.from);
            break;
          case "bits": {
            schema.bits = {};
            for (const key2 in args[index]) {
              if (typeof args[index][key2] !== "number") continue;
              schema.bits[key2] = args[index][key2];
            }
            break;
          }
          case "callback": {
            const callback = schema.callback = args[index];
            callback["toJSON"] ||= () => callback.toString();
            break;
          }
          case "constructor": {
            const constructor = schema.constructor = args[index];
            if (typeof constructor === "function") {
              ;
              constructor["toJSON"] ||= () => constructor["name"];
            }
            break;
          }
          default:
            schema[key] = args[index];
        }
      });
      if (name2 === "object" || name2 === "dict") {
        schema.meta.default = {};
      } else if (name2 === "array" || name2 === "tuple") {
        schema.meta.default = [];
      } else if (name2 === "bitset") {
        schema.meta.default = 0;
      }
      return schema;
    }
  });
}
defineMethod("is", ["constructor"], ({ constructor }) => {
  if (typeof constructor === "function") {
    return constructor.name;
  } else {
    return constructor;
  }
});
defineMethod("any", [], () => "any");
defineMethod("never", [], () => "never");
defineMethod("const", ["value"], ({ value }) => typeof value === "string" ? JSON.stringify(value) : value);
defineMethod("string", [], () => "string");
defineMethod("number", [], () => "number");
defineMethod("boolean", [], () => "boolean");
defineMethod("bitset", ["bits"], () => "bitset");
defineMethod("function", [], () => "function");
defineMethod("array", ["inner"], ({ inner }) => `${inner.toString(true)}[]`);
defineMethod("dict", ["inner", "sKey"], ({ inner, sKey }) => `{ [key: ${sKey.toString()}]: ${inner.toString()} }`);
defineMethod("tuple", ["list"], ({ list }) => `[${list.map((inner) => inner.toString()).join(", ")}]`);
defineMethod("object", ["dict"], ({ dict }) => {
  if (Object.keys(dict).length === 0) return "{}";
  return `{ ${Object.entries(dict).map(([key, inner]) => {
    return `${key}${inner.meta.required ? "" : "?"}: ${inner.toString()}`;
  }).join(", ")} }`;
});
defineMethod("union", ["list"], ({ list }, inline) => {
  const result = list.map(({ toString: format }) => format()).join(" | ");
  return inline ? `(${result})` : result;
});
defineMethod("intersect", ["list"], ({ list }) => {
  return `${list.map((inner) => inner.toString(true)).join(" & ")}`;
});
defineMethod("transform", ["inner", "callback", "preserve"], ({ inner }, isInner) => inner.toString(isInner));
var src_default = Schema;

// packages/memory/memory/src/index.ts
import { Service } from "@deepseek-ai/cordis";

// packages/memory/memory/src/brand.ts
function SourceId(id) {
  return id;
}
function ChunkId(id) {
  return id;
}
function MemoryEntryId(id) {
  return id;
}

// packages/memory/memory/src/index.ts
var MemoryService = class extends Service {
  constructor(ctx) {
    super(ctx, "memory");
  }
  /**
   * Format retrieval hits into a compact, model-ready text block.
   * @param hits - ranked hits to format.
   * @returns formatted context string.
   */
  formatHitsForContext(hits) {
    if (hits.length === 0) return "";
    return hits.map(
      (hit, i) => `[Memory #${i + 1} | source=${hit.sourceId} | kind=${hit.sourceKind} | title="${hit.title}" | score=${hit.score.toFixed(4)}]
${hit.content}`
    ).join("\n\n");
  }
};

// packages/memory/memory-sqlite/src/schema.ts
import { DatabaseSync } from "node:sqlite";
import { mkdir, open } from "node:fs/promises";
import { dirname, resolve as resolve2 } from "node:path";
var MEMORY_SQLITE_SCHEMA_VERSION = 1;
async function createDatabaseFile(path) {
  try {
    const handle = await open(path, "wx", 384);
    await handle.close();
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
async function openMemoryDatabase(path, journalMode) {
  const actual = path === ":memory:" ? path : resolve2(path);
  if (actual !== ":memory:") {
    await mkdir(dirname(actual), { recursive: true, mode: 448 });
    await createDatabaseFile(actual);
  }
  const db = new DatabaseSync(actual);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}`);
    const { user_version: onDisk } = db.prepare("PRAGMA user_version").get();
    if (onDisk !== 0 && onDisk !== MEMORY_SQLITE_SCHEMA_VERSION) {
      throw new Error(
        `memory database at "${actual}" has schema version ${onDisk}, expected ${MEMORY_SQLITE_SCHEMA_VERSION}`
      );
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS cold_sources (
        source_id     TEXT PRIMARY KEY,
        source_kind   TEXT NOT NULL,
        session_id    TEXT,
        title         TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS cold_chunks (
        chunk_id     TEXT PRIMARY KEY,
        source_id    TEXT NOT NULL REFERENCES cold_sources(source_id) ON DELETE CASCADE,
        chunk_index  INTEGER NOT NULL,
        content      TEXT NOT NULL,
        token_count  INTEGER NOT NULL,
        seq_start    INTEGER,
        seq_end      INTEGER,
        created_at   INTEGER NOT NULL
      ) STRICT
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cold_chunks_source
      ON cold_chunks(source_id, chunk_index)
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS warm_entries (
        entry_id      TEXT PRIMARY KEY,
        chunk_id      TEXT NOT NULL REFERENCES cold_chunks(chunk_id) ON DELETE CASCADE,
        source_id     TEXT NOT NULL REFERENCES cold_sources(source_id) ON DELETE CASCADE,
        summary       TEXT NOT NULL,
        keywords      TEXT NOT NULL,
        embedding     BLOB NOT NULL,
        embedding_dim INTEGER NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_warm_entries_chunk
      ON warm_entries(chunk_id)
    `);
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS warm_fts USING fts5(
        entry_id UNINDEXED,
        chunk_id UNINDEXED,
        summary,
        keywords,
        content,
        tokenize = 'porter unicode61'
      )
    `);
    if (onDisk === 0) {
      db.exec(`PRAGMA user_version = ${MEMORY_SQLITE_SCHEMA_VERSION}`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// packages/memory/memory-sqlite/src/search.ts
function buildFtsQuery(raw) {
  const terms = raw.toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length >= 2);
  if (terms.length === 0) return "";
  const unique = [...new Set(terms)].slice(0, 24);
  return unique.map((t) => `"${t}"`).join(" OR ");
}
function cosineFromBlob(queryVec, blob, dim) {
  if (dim !== queryVec.length || blob.byteLength !== dim * 4) return 0;
  const view = new Float32Array(blob.buffer, blob.byteOffset, dim);
  let dot = 0;
  for (let i = 0; i < dim; i++) {
    dot += queryVec[i] * view[i];
  }
  return dot;
}
function executeHybridSearch(db, query, queryVec, budgetTokens, opts) {
  const startedAt = performance.now();
  const mode = query.mode ?? "hybrid";
  const topK = Math.max(1, query.topK ?? opts.defaultTopK);
  const effectiveBudget = Math.max(
    1,
    Math.min(budgetTokens ?? opts.defaultMaxTokens, query.maxTokens ?? opts.defaultMaxTokens)
  );
  const minScore = query.minScore ?? opts.defaultMinScore;
  const candidateLimit = Math.max(topK * 4, 24);
  const bm25Ranks = /* @__PURE__ */ new Map();
  const vectorRanks = /* @__PURE__ */ new Map();
  const vectorSims = /* @__PURE__ */ new Map();
  if (mode === "hybrid" || mode === "bm25") {
    const ftsQuery = buildFtsQuery(query.query);
    if (ftsQuery.length > 0) {
      const filters = ["warm_fts MATCH ?"];
      const params = [ftsQuery];
      if (query.sessionId !== void 0) {
        filters.push("cs.session_id = ?");
        params.push(query.sessionId);
      }
      if (query.sourceKind !== void 0) {
        filters.push("cs.source_kind = ?");
        params.push(query.sourceKind);
      }
      params.push(candidateLimit);
      const sql = `
        SELECT wf.entry_id AS entryId
        FROM warm_fts wf
        JOIN warm_entries we ON we.entry_id = wf.entry_id
        JOIN cold_sources cs ON cs.source_id = we.source_id
        WHERE ${filters.join(" AND ")}
        ORDER BY bm25(warm_fts) ASC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params);
      rows.forEach((row, idx) => {
        bm25Ranks.set(row.entryId, idx + 1);
      });
    }
  }
  const allFilters = [];
  const allParams = [];
  if (query.sessionId !== void 0) {
    allFilters.push("cs.session_id = ?");
    allParams.push(query.sessionId);
  }
  if (query.sourceKind !== void 0) {
    allFilters.push("cs.source_kind = ?");
    allParams.push(query.sourceKind);
  }
  const whereClause = allFilters.length > 0 ? `WHERE ${allFilters.join(" AND ")}` : "";
  const candidateRows = db.prepare(`
    SELECT
      we.entry_id AS entryId,
      we.chunk_id AS chunkId,
      we.source_id AS sourceId,
      cs.source_kind AS sourceKind,
      cs.title AS title,
      we.summary AS summary,
      cc.content AS content,
      cc.token_count AS tokenCount,
      cc.seq_start AS seqStart,
      cc.seq_end AS seqEnd,
      we.created_at AS createdAt,
      we.embedding AS embedding,
      we.embedding_dim AS embeddingDim
    FROM warm_entries we
    JOIN cold_chunks cc ON cc.chunk_id = we.chunk_id
    JOIN cold_sources cs ON cs.source_id = we.source_id
    ${whereClause}
  `).all(...allParams);
  if ((mode === "hybrid" || mode === "vector") && candidateRows.length > 0) {
    const scored = candidateRows.map((row) => ({
      entryId: row.entryId,
      sim: cosineFromBlob(queryVec, row.embedding, row.embeddingDim)
    })).sort((a, b) => b.sim - a.sim).slice(0, candidateLimit);
    scored.forEach((item, idx) => {
      vectorRanks.set(item.entryId, idx + 1);
      vectorSims.set(item.entryId, item.sim);
    });
  }
  let maxCreatedAt = 1;
  for (const row of candidateRows) {
    if (row.createdAt > maxCreatedAt) maxCreatedAt = row.createdAt;
  }
  const ranked = [];
  for (const row of candidateRows) {
    const bm25Rank = bm25Ranks.get(row.entryId);
    const vectorRank = vectorRanks.get(row.entryId);
    if (bm25Rank === void 0 && vectorRank === void 0) continue;
    let score = 0;
    if (bm25Rank !== void 0) {
      score += opts.bm25Weight / (opts.rrfK + bm25Rank);
    }
    if (vectorRank !== void 0) {
      const sim = Math.max(0, vectorSims.get(row.entryId) ?? 0);
      score += opts.vectorWeight / (opts.rrfK + vectorRank) * (0.5 + 0.5 * sim);
    }
    if (opts.recencyWeight > 0 && maxCreatedAt > 0) {
      const ageRatio = Math.max(0, Math.min(1, row.createdAt / maxCreatedAt));
      score += opts.recencyWeight * ageRatio * 0.01;
    }
    if (score < minScore) continue;
    ranked.push({
      entryId: MemoryEntryId(row.entryId),
      chunkId: ChunkId(row.chunkId),
      sourceId: SourceId(row.sourceId),
      sourceKind: row.sourceKind,
      title: row.title,
      summary: row.summary,
      content: row.content,
      tokenCount: row.tokenCount,
      score,
      ...bm25Rank !== void 0 ? { bm25Rank } : {},
      ...vectorRank !== void 0 ? { vectorRank } : {},
      ...row.seqStart !== null ? { seqStart: row.seqStart } : {},
      ...row.seqEnd !== null ? { seqEnd: row.seqEnd } : {},
      createdAt: row.createdAt
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  const selected = [];
  let totalTokensInjected = 0;
  let truncatedByBudget = false;
  for (const hit of ranked) {
    if (selected.length >= topK) break;
    if (totalTokensInjected + hit.tokenCount > effectiveBudget) {
      truncatedByBudget = true;
      continue;
    }
    selected.push(hit);
    totalTokensInjected += hit.tokenCount;
  }
  return {
    query: query.query,
    hits: selected,
    totalCandidates: ranked.length,
    totalTokensInjected,
    budgetTokens: effectiveBudget,
    truncatedByBudget,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100
  };
}

// packages/memory/memory-sqlite/src/index.ts
var Config = src_default.object({
  path: src_default.string().default(":memory:"),
  journalMode: src_default.union(["wal", "delete", "truncate", "persist"]).default("wal"),
  rrfK: src_default.number().step(1).min(1).default(60),
  bm25Weight: src_default.number().min(0).default(1),
  vectorWeight: src_default.number().min(0).default(1.2),
  recencyWeight: src_default.number().min(0).default(0.15),
  defaultTopK: src_default.number().step(1).min(1).max(50).default(5),
  defaultMaxTokens: src_default.number().step(1).min(64).max(32768).default(1500),
  defaultMinScore: src_default.number().min(0).default(5e-3)
});
function resolveConfig(config) {
  return {
    path: config.path ?? ":memory:",
    journalMode: config.journalMode ?? "wal",
    rrfK: config.rrfK ?? 60,
    bm25Weight: config.bm25Weight ?? 1,
    vectorWeight: config.vectorWeight ?? 1.2,
    recencyWeight: config.recencyWeight ?? 0.15,
    defaultTopK: config.defaultTopK ?? 5,
    defaultMaxTokens: config.defaultMaxTokens ?? 1500,
    defaultMinScore: config.defaultMinScore ?? 5e-3
  };
}
var MemorySqliteService = class extends MemoryService {
  cfg;
  dbPromise;
  dbInstance;
  constructor(ctx, cfg) {
    super(ctx);
    this.cfg = cfg;
    ctx.effect(function* () {
      yield async () => {
        await this.close();
      };
    }.bind(this), "memory-sqlite lifecycle");
  }
  async db() {
    if (this.dbInstance !== void 0) return this.dbInstance;
    if (this.dbPromise === void 0) {
      this.dbPromise = openMemoryDatabase(this.cfg.path, this.cfg.journalMode).then((db) => {
        this.dbInstance = db;
        return db;
      });
    }
    return this.dbPromise;
  }
  async close() {
    if (this.dbInstance !== void 0) {
      this.dbInstance.close();
      this.dbInstance = void 0;
      this.dbPromise = void 0;
    } else if (this.dbPromise !== void 0) {
      const db = await this.dbPromise;
      db.close();
      this.dbInstance = void 0;
      this.dbPromise = void 0;
    }
  }
  async ingest(input) {
    const db = await this.db();
    const sourceId = input.sourceId ?? SourceId(`src_${randomUUID()}`);
    const now = Date.now();
    const textsToEmbed = input.chunks.map((c) => `${input.title}
${c.summary}
${c.content}`);
    const embeddings = await this.ctx.embeddings.embed(textsToEmbed);
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(`
        INSERT OR REPLACE INTO cold_sources (source_id, source_kind, session_id, title, metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        sourceId,
        input.sourceKind,
        input.sessionId ?? null,
        input.title,
        JSON.stringify(input.metadata ?? {}),
        now
      );
      const insertChunk = db.prepare(`
        INSERT INTO cold_chunks (chunk_id, source_id, chunk_index, content, token_count, seq_start, seq_end, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertWarm = db.prepare(`
        INSERT INTO warm_entries (entry_id, chunk_id, source_id, summary, keywords, embedding, embedding_dim, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertFts = db.prepare(`
        INSERT INTO warm_fts (entry_id, chunk_id, summary, keywords, content)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (let i = 0; i < input.chunks.length; i++) {
        const chunk = input.chunks[i];
        const vec = embeddings[i];
        const chunkId = ChunkId(`chk_${randomUUID()}`);
        const entryId = MemoryEntryId(`wrm_${randomUUID()}`);
        const bytes = new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
        insertChunk.run(
          chunkId,
          sourceId,
          chunk.chunkIndex,
          chunk.content,
          chunk.tokenCount,
          chunk.seqStart ?? null,
          chunk.seqEnd ?? null,
          now
        );
        insertWarm.run(
          entryId,
          chunkId,
          sourceId,
          chunk.summary,
          chunk.keywords,
          bytes,
          vec.length,
          now
        );
        insertFts.run(entryId, chunkId, chunk.summary, chunk.keywords, chunk.content);
      }
      db.exec("COMMIT");
      return sourceId;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async retrieve(query, budgetTokens) {
    const db = await this.db();
    const [queryVec] = await this.ctx.embeddings.embed([query.query]);
    return executeHybridSearch(db, query, queryVec, budgetTokens, {
      rrfK: this.cfg.rrfK,
      bm25Weight: this.cfg.bm25Weight,
      vectorWeight: this.cfg.vectorWeight,
      recencyWeight: this.cfg.recencyWeight,
      defaultTopK: this.cfg.defaultTopK,
      defaultMaxTokens: this.cfg.defaultMaxTokens,
      defaultMinScore: this.cfg.defaultMinScore
    });
  }
  async inspectWarm(query, limit = 10) {
    const db = await this.db();
    const ftsQuery = buildFtsQuery(query);
    if (ftsQuery.length === 0) {
      const rows2 = db.prepare(`
        SELECT entry_id AS entryId, chunk_id AS chunkId, source_id AS sourceId,
               summary, keywords, embedding, embedding_dim AS embeddingDim, created_at AS createdAt
        FROM warm_entries
        ORDER BY created_at DESC
        LIMIT ?
      `).all(limit);
      return rows2.map((r) => ({
        entryId: MemoryEntryId(r.entryId),
        chunkId: ChunkId(r.chunkId),
        sourceId: SourceId(r.sourceId),
        summary: r.summary,
        keywords: r.keywords,
        embedding: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embeddingDim),
        embeddingDim: r.embeddingDim,
        createdAt: r.createdAt
      }));
    }
    const rows = db.prepare(`
      SELECT we.entry_id AS entryId, we.chunk_id AS chunkId, we.source_id AS sourceId,
             we.summary AS summary, we.keywords AS keywords, we.embedding AS embedding,
             we.embedding_dim AS embeddingDim, we.created_at AS createdAt
      FROM warm_fts wf
      JOIN warm_entries we ON we.entry_id = wf.entry_id
      WHERE warm_fts MATCH ?
      ORDER BY bm25(warm_fts) ASC
      LIMIT ?
    `).all(ftsQuery, limit);
    return rows.map((r) => ({
      entryId: MemoryEntryId(r.entryId),
      chunkId: ChunkId(r.chunkId),
      sourceId: SourceId(r.sourceId),
      summary: r.summary,
      keywords: r.keywords,
      embedding: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embeddingDim),
      embeddingDim: r.embeddingDim,
      createdAt: r.createdAt
    }));
  }
  async getColdChunk(chunkId) {
    const db = await this.db();
    const row = db.prepare(`
      SELECT cc.chunk_id AS chunkId, cc.source_id AS sourceId, cs.source_kind AS sourceKind,
             cs.session_id AS sessionId, cs.title AS title, cc.chunk_index AS chunkIndex,
             cc.content AS content, cc.token_count AS tokenCount, cc.seq_start AS seqStart,
             cc.seq_end AS seqEnd, cs.metadata_json AS metadataJson, cc.created_at AS createdAt
      FROM cold_chunks cc
      JOIN cold_sources cs ON cs.source_id = cc.source_id
      WHERE cc.chunk_id = ?
    `).get(chunkId);
    if (row === void 0) return void 0;
    return {
      chunkId: ChunkId(row.chunkId),
      sourceId: SourceId(row.sourceId),
      sourceKind: row.sourceKind,
      ...row.sessionId !== null ? { sessionId: row.sessionId } : {},
      title: row.title,
      chunkIndex: row.chunkIndex,
      content: row.content,
      tokenCount: row.tokenCount,
      ...row.seqStart !== null ? { seqStart: row.seqStart } : {},
      ...row.seqEnd !== null ? { seqEnd: row.seqEnd } : {},
      metadata: JSON.parse(row.metadataJson),
      createdAt: row.createdAt
    };
  }
  async deleteSession(sessionId) {
    const db = await this.db();
    db.exec("BEGIN IMMEDIATE");
    try {
      const entryRows = db.prepare(`
        SELECT we.entry_id AS entryId
        FROM warm_entries we
        JOIN cold_sources cs ON cs.source_id = we.source_id
        WHERE cs.session_id = ?
      `).all(sessionId);
      const delFts = db.prepare("DELETE FROM warm_fts WHERE entry_id = ?");
      for (const row of entryRows) {
        delFts.run(row.entryId);
      }
      const countRow = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM cold_chunks cc
        JOIN cold_sources cs ON cs.source_id = cc.source_id
        WHERE cs.session_id = ?
      `).get(sessionId);
      db.prepare("DELETE FROM cold_sources WHERE session_id = ?").run(sessionId);
      db.exec("COMMIT");
      return countRow.cnt;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async stats() {
    const db = await this.db();
    const row = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM cold_sources) AS totalSources,
        (SELECT COUNT(*) FROM cold_chunks) AS totalColdChunks,
        (SELECT COUNT(*) FROM warm_entries) AS totalWarmEntries,
        (SELECT COALESCE(SUM(token_count), 0) FROM cold_chunks) AS totalColdTokens
    `).get();
    return {
      ...row,
      dbPath: this.cfg.path
    };
  }
};
var name = "memory-sqlite";
var inject = ["embeddings"];
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  ctx.plugin(MemorySqliteService, resolved);
}
export {
  Config,
  apply,
  inject,
  name
};
