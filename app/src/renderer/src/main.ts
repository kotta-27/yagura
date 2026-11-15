import { createApp } from 'vue'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource/zen-kaku-gothic-new/400.css'
import '@fontsource/zen-kaku-gothic-new/500.css'
import '@fontsource/zen-kaku-gothic-new/700.css'
import '@xterm/xterm/css/xterm.css'
import './style.css'
import App from './App.vue'
import { init } from './store'

init().then(() => createApp(App).mount('#app'))
