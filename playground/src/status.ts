import { ref } from 'vue'

/** One line saying what last happened, shown at the top of every page. */
const status = ref('Ready')

export function useStatus() {
  return { status, say: (text: string) => (status.value = text) }
}
