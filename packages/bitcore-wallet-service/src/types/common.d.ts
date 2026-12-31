import type { tags } from 'typia';

/** Key-value pairs for Object.entries on a known string-keyed map. */
export type Entries<T> = Array<{ [K in keyof T]-?: [K, T[K]] }[keyof T]>;

/** A string with at least one character. */
export type NonEmptyString = string & tags.MinLength<1>;

/** A number, or its string form. Clients serialize bigint values as strings. */
export type Numeric = number | string;

/** A non-negative integer written as digits, e.g. a numeric query parameter. */
export type UnsignedIntString = string & tags.Pattern<'^\\d+$'>;

/** The formats the API returns proposal numbers in. bigint can't be serialized to JSON. */
export type ApiNumberFormat = 'hex' | 'number' | 'string';

/** A query parameter's value: a string, or an array when the parameter is repeated. */
export type QueryParam = string | string[];
