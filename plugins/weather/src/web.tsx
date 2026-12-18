// Frontend entry of @pluxum/weather: a category's weather in its header, rail badge and the home
// page's summary. The host mounts it only while `/meta` lists forum-weather.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { WeatherBadge, WeatherHeader, WeatherSummary } from './web/weather/weather.tsx'

export const webPlugins = defineWebPlugins({
	'forum-weather': {
		slots: {
			'category.header': WeatherHeader,
			'category.badges': WeatherBadge,
			'home.sidebar': WeatherSummary,
		},
	},
})
