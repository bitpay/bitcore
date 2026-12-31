import typia from 'typia';
import { dropNulls, parser, pruneCopy } from './helpers';
import type { AdvertRef, AdvertsByCountryOpts, AdvertsQuery, CreateAdvertOpts } from '../../types/advertisements';

/** Validates a create-advert request body. Top-level null fields are removed. */
export const parseCreateAdvert = parser(
  typia.createValidate<CreateAdvertOpts>(),
  pruneCopy(typia.misc.createPrune<CreateAdvertOpts>()),
  dropNulls
);

/** Validates the advert id of a route that takes nothing else. */
export const parseAdvertRef = parser(typia.createValidate<AdvertRef>(), ({ adId }) => ({ adId }));

/** Validates the country of `GET /v1/advertisements/country/:country`. */
export const parseAdvertsByCountry = parser(typia.createValidate<AdvertsByCountryOpts>(), ({ country }) => ({ country }));

/** Validates the query of `GET /v1/advertisements/`. */
export const parseAdvertsQuery = parser(typia.createValidate<AdvertsQuery>(), ({ testing }) => ({ testing }));
