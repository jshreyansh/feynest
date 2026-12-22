/**
 * Feynest Artifact Craft Kit v1 - preact.js
 * Offline Preact + hooks + htm ESM bundle served at `/__feynest/kit/v1/preact.js`.
 */
import { h, render, Component, Fragment, createContext, createRef, toChildArray } from "preact";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useRef,
  useReducer,
  useContext,
  useId,
} from "preact/hooks";
import htm from "htm";

export const html = htm.bind(h);

export {
  h,
  render,
  Component,
  Fragment,
  createContext,
  createRef,
  toChildArray,
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useRef,
  useReducer,
  useContext,
  useId,
};
