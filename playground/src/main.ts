import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import App from './App.vue'
import AskView from './views/AskView.vue'
import SignInView from './views/SignInView.vue'
import ListView from './views/ListView.vue'
import './style.css'

const router = createRouter({
  // Hash history, so any static server (or none) can serve every page.
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'ask', component: AskView },
    { path: '/sign-in', name: 'sign-in', component: SignInView },
    { path: '/list', name: 'list', component: ListView },
  ],
})

createApp(App).use(router).mount('#app')
