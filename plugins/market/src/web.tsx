// Frontend entry of @pluxum/market: the catalogue and its plugins, how to list one, and the review desk.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { EXT_ID } from './shared.ts'
import { catalogPage } from './web/catalog.tsx'
import { listingPage } from './web/listing.tsx'
import { reviewPage } from './web/review.tsx'

export const webPlugins = defineWebPlugins({
	[EXT_ID]: { pages: [catalogPage, listingPage, reviewPage] },
})
