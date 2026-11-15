/// <reference types="vite/client" />
import type { YaguraApi } from '../../preload/index'

declare global {
  interface Window {
    yagura: YaguraApi
  }
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}
