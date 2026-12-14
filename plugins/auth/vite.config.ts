import { pluginViteConfig } from '../../scripts/vite-tasks'
import packConfig from './tsdown.config'

export default pluginViteConfig(packConfig, { extraTestEnv: ['FORUM_TEST_REDIS_URL'] })
