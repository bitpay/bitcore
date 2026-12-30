import _ from 'lodash';

/**
 * A stored advert. Only the id is present on every record.
 *
 * An advert created through `createAdvert` has a title and every other field below. Storage persists
 * a field that holds no value as null, so a field the creator omitted reads back as null. `createAdvert`
 * never sets `appVersion`, so it is null on those adverts.
 *
 * Other records can lack fields. Activating or deactivating an unknown id upserts a record that holds
 * only the id, `isAdActive` and `isTesting`, so its title and other fields are absent. Records stored
 * before titles were validated may hold a null title.
 */
export interface IAdvertisement {
  advertisementId: string;
  title?: string | null;
  name?: string | null;
  country?: string | null;
  type?: string | null;
  body?: string | null;
  imgUrl?: string | null;
  linkText?: string | null;
  linkUrl?: string | null;
  app?: string | null;
  dismissible?: boolean | null;
  /** Clients send a signature string; a boolean is also accepted. Stored as given. */
  signature?: boolean | string | null;
  isAdActive?: boolean | null;
  isTesting?: boolean | null;
  appVersion?: string | null;
}

export class Advertisement implements IAdvertisement {
  advertisementId: string;
  title?: string | null;
  name?: string | null;
  country?: string | null;
  type?: string | null;
  body?: string | null;
  imgUrl?: string | null;
  linkText?: string | null;
  linkUrl?: string | null;
  app?: string | null;
  dismissible?: boolean | null;
  signature?: boolean | string | null;
  isAdActive?: boolean | null;
  isTesting?: boolean | null;
  appVersion?: string | null;

  static create(opts) {
    opts = opts || {};
    const x = new Advertisement();
    x.name = opts.name;
    x.title = opts.title;
    x.country = opts.country;
    x.type = opts.type;
    x.body = opts.body;
    x.imgUrl = opts.imgUrl;
    x.linkText = opts.linkText;
    x.linkUrl = opts.linkUrl;
    x.app = opts.app;
    x.dismissible = opts.dismissible;
    x.signature = opts.signature;
    x.isAdActive = opts.isAdActive;
    x.isTesting = opts.isTesting;
    x.appVersion = opts.appVersion;

    return x;
  }

  static fromObj(obj) {
    const x = new Advertisement();
    x.name = obj.name;
    x.advertisementId = obj.advertisementId;
    x.title = obj.title;
    x.country = obj.country;
    x.type = obj.type;
    x.body = obj.body;
    x.imgUrl = obj.imgUrl;
    x.linkText = obj.linkText;
    x.linkUrl = obj.linkUrl;
    x.app = obj.app;
    x.dismissible = obj.dismissible;
    x.signature = obj.signature;
    x.isAdActive = obj.isAdActive;
    x.isTesting = obj.isTesting;
    x.appVersion = obj.appVersion;

    return x;
  }

  toObject() {
    const x: any = _.cloneDeep(this);
    return x;
  }
}
