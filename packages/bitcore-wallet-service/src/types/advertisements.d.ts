import type { NonEmptyString } from './common';

/**
 * A create-advert request body, after the parser removes its top-level null fields. The service
 * copies these fields into the stored advert, except `adId`, which it only uses to look for a
 * duplicate. Other fields, such as `appVersion`, are accepted and ignored. The stored advert is
 * described by the model's `IAdvertisement`.
 */
export interface CreateAdvertOpts {
  title: string;
  /**
   * The stored advert's id, which storage upserts by. A new id is generated when it is absent. The
   * duplicate check does not read it.
   */
  advertisementId?: string;
  /**
   * Used only to look for a duplicate: if an advert with this id exists, the service refuses the
   * request with AD_ALREADY_EXISTS, whatever `advertisementId` is. It is not the stored advert's id.
   */
  adId?: string;
  name?: string;
  country?: string;
  type?: string;
  body?: string;
  imgUrl?: string;
  linkText?: string;
  linkUrl?: string;
  app?: string;
  dismissible?: boolean;
  /** Clients send a signature string; a boolean is also accepted. Stored as given. */
  signature?: boolean | string;
  isAdActive?: boolean;
  isTesting?: boolean;
}

/** Identifies one advert by the id in the route. */
export interface AdvertRef {
  adId: NonEmptyString;
}

export interface AdvertsByCountryOpts {
  country: string;
}

export interface AdvertsQuery {
  /** Any non-empty value lists the testing adverts instead of the active ones. */
  testing?: string;
}
