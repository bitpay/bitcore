import fs from 'fs';
import path from 'path';
import _ from 'lodash';
import { logger } from './lib/logger';
import { PRICE_ALERT_DEFAULTS } from './lib/pricealerts/config';

const Config = (): any => {
  const defaultConfig = {
    basePath: '/bws/api',
    disableLogs: false,
    port: 3232,

    // Uncomment to make BWS a forking server
    // cluster: true,

    // Uncomment to set the number or process (will use the nr of availalbe CPUs by default)
    // clusterInstances: 4,

    // https: true,
    // privateKeyFile: 'private.pem',
    // certificateFile: 'cert.pem',
    // //// The following is only for certs which are not
    // //// trusted by nodejs 'https' by default
    // //// CAs like Verisign do not require this
    // CAinter1: '', // ex. 'COMODORSADomainValidationSecureServerCA.crt'
    // CAinter2: '', // ex. 'COMODORSAAddTrustCA.crt'
    // CAroot: '', // ex. 'AddTrustExternalCARoot.crt'

    storageOpts: {
      mongoDb: {
        uri: 'mongodb://0.0.0.0:27017/bws',
        dbname: 'bws'
      }
    },
    messageBrokerOpts: {
      //  To use message broker server, uncomment this:
      messageBrokerServer: {
        url: 'http://localhost:3380'
      }
    },
    blockchainExplorerOpts: {
      btc: {
        livenet: {
          url: 'https://api.bitcore.io'
        },
        testnet3: {
          url: 'https://api.bitcore.io'
        },
        testnet4: {
          url: 'https://api.bitcore.io'
        }
      },
      bch: {
        livenet: {
          url: 'https://api.bitcore.io'
        },
        testnet3: {
          url: 'https://api.bitcore.io'
        },
        testnet4: {
          url: 'https://api.bitcore.io'
        },
        scalenet: {
          url: 'https://api.bitcore.io'
        },
        chipnet: {
          url: 'https://api.bitcore.io'
        }
      },
      doge: {
        livenet: {
          url: 'https://api.bitcore.io'
        },
        testnet3: {
          url: 'https://api.bitcore.io'
        }
      },
      ltc: {
        livenet: {
          url: 'https://api.bitcore.io'
        },
        testnet4: {
          url: 'https://api.bitcore.io'
        }
      },
      xrp: {
        livenet: {
          url: 'https://api-xrp.bitcore.io'
        },
        testnet: {
          url: 'https://api-xrp.bitcore.io'
        }
      },
      eth: {
        livenet: {
          url: 'https://api-eth.bitcore.io'
        },
        sepolia: {
          url: 'https://api-eth.bitcore.io'
        }
      },
      matic: {
        livenet: {
          url: 'https://api-matic.bitcore.io'
        },
        amoy: {
          url: 'https://api-matic.bitcore.io'
        }
      },
      arb: {
        livenet: {
          url: 'https://api-eth.bitcore.io'
        },
        sepolia: {
          url: 'https://api-eth.bitcore.io'
        }
      },
      base: {
        livenet: {
          url: 'https://api-eth.bitcore.io'
        },
        sepolia: {
          url: 'https://api-eth.bitcore.io'
        }
      },
      op: {
        livenet: {
          url: 'https://api-eth.bitcore.io'
        },
        sepolia: {
          url: 'https://api-eth.bitcore.io'
        }
      },
      arc: {
        livenet: {
          url: 'https://api-eth.bitcore.io'
        },
        testnet: {
          url: 'https://api-eth.bitcore.io'
        }
      },
      sol: {
        livenet: {
          url: 'https://api-sol.bitcore.io'
        },
        testnet: {
          url: 'https://api-sol.bitcore.io'
        },
        devnet: {
          url: 'https://api-sol.bitcore.io'
        }
      },
      socketApiKey: 'socketApiKey'
    },
    pushNotificationsOpts: {
      templatePath: 'templates',
      defaultLanguage: 'en',
      defaultUnit: 'btc',
      subjectPrefix: '',
      pushServerUrl: 'https://fcm.googleapis.com/fcm',
      pushServerUrlBraze: 'https://rest.iad-05.braze.com',
      authorizationKey: 'You_have_to_put_something_here',
      authorizationKeyBraze: 'You_have_to_put_something_here'
    },
    priceAlertsOpts: { ...PRICE_ALERT_DEFAULTS },
    fiatRateServiceOpts: {
      defaultProvider: 'BitPay',
      fetchInterval: 5 // in minutes
    },
    maintenanceOpts: {
      maintenanceMode: false
    },
    emailOpts: {
      mailer: 'sendgrid', // Valid options: sendgrid, nodemailer, mailersend
      sendGridApiKey: process.env.SENDGRID_API_KEY, // Override in bws.config.js or set the env var
      mailerSendApiKey: process.env.MAILERSEND_API_KEY, // Override in bws.config.js or set the env var
      from: 'override me in bws.config.js',

      // // nodemailer config
      // host: 'localhost',
      // port: 25,
      // ignoreTLS: true,
      // subjectPrefix: '[Wallet Service]',
      // from: 'wallet-service@bitcore.io',
      // // Note: Prod templates are in a the copay-emails repo (https://github.com/bitpay/copay-emails)
      // templatePath: 'templates',
      // defaultLanguage: 'en',
      // defaultUnit: 'btc',
      // publicTxUrlTemplate: {
      //   btc: {
      //     livenet: 'https://bitpay.com/insight/#/BTC/mainnet/tx/{{txid}}',
      //     testnet: 'https://bitpay.com/insight/#/BTC/testnet/tx/{{txid}}',
      //   },
      //   bch: {
      //     livenet: 'https://bitpay.com/insight/#/BCH/mainnet/tx/{{txid}}',
      //     testnet: 'https://bitpay.com/insight/#/BCH/testnet/tx/{{txid}}',
      //   },
      //   eth: {
      //     livenet: 'https://etherscan.io/tx/{{txid}}',
      //     testnet: 'https://kovan.etherscan.io/tx/{{txid}}',
      //   },
      //   xrp: {
      //     livenet: 'https://xrpscan.com/tx/{{txid}}',
      //     testnet: 'https://test.bithomp.com/explorer//tx/{{txid}}',
      //   },
      //   doge: {
      //     livenet: 'https://blockchair.com/dogecoin/transaction/{{txid}}',
      //     testnet: 'https://sochain.com/tx/DOGETEST/{{txid}}',
      //   },
      //   ltc: {
      //     livenet: 'https://bitpay.com/insight/#/LTC/mainnet/tx/{{txid}}',
      //     testnet: 'https://bitpay.com/insight/#/LTC/testnet/tx/{{txid}}',
      //   }
      // }
    },
    services: {
      buyCrypto: {
        disabled: false,
        banxa: {
          disabled: false,
          removed: false
        },
        moonpay: {
          disabled: false,
          removed: false
        },
        ramp: {
          disabled: false,
          removed: false
        },
        sardine: {
          disabled: false,
          removed: false
        },
        simplex: {
          disabled: false,
          removed: false
        },
        transak: {
          disabled: false,
          removed: false
        }
      },
      sellCrypto: {
        disabled: false,
        moonpay: {
          disabled: false,
          removed: false
        },
        simplex: {
          disabled: false,
          removed: false
        }
      },
      swapCrypto: {
        disabled: false,
        changelly: {
          disabled: false,
          removed: false
        },
        moonpay: {
          // Enable once moonpaySwap credentials are configured
          disabled: true,
          removed: false
        },
        thorswap: {
          disabled: false,
          removed: false,
          // config: {
          //   affiliateAddress: 'thorname_here',
          //   affiliateBasisPoints: 'type_number_fee_here'
          // }
        }
      },
    },
    suspendedChains: [],
    staticRoot: '/tmp/static',
    // banxa : {
    //   webhooksEnabled: false,
    //   sandbox: {
    //     api: 'https://bitpay.banxa-sandbox.com/api',
    //     apiKey: 'banxa_sandbox_api_key_here',
    //     secretKey: 'banxa_sandbox_secret_key_here',
    //     webhookSecretKey: 'banxa_sandbox_webhook_secret_key_here',
    //     webhookPath: '/bws/api/v1/service/banxa/webhook',
    //   },
    //   production: {
    //     api: 'https://bitpay.banxa-sandbox.com/api',
    //     apiKey: 'banxa_production_api_key_here',
    //     secretKey: 'banxa_production_secret_key_here',
    //     webhookSecretKey: 'banxa_production_webhook_secret_key_here',
    //     webhookPath: '/bws/api/v1/service/banxa/webhook',
    //   },
    //   sandboxWeb: {
    //     api: 'https://bitpay.banxa-sandbox.com/api',
    //     apiKey: 'banxa_sandbox_web_api_key_here',
    //     secretKey: 'banxa_sandbox_web_secret_key_here',
    //   },
    //   productionWeb: {
    //     api: 'https://bitpay.banxa-sandbox.com/api',
    //     apiKey: 'banxa_production_web_api_key_here',
    //     secretKey: 'banxa_production_web_secret_key_here',
    //   },
    // },
    // moonpay: {
    //   webhooksEnabled: false,
    //   sandbox: {
    //     apiKey: 'moonpay_sandbox_api_key_here',
    //     api: 'https://api.moonpay.dev',
    //     widgetApi: 'https://buy-sandbox.moonpay.com',
    //     sellWidgetApi: 'https://sell-sandbox.moonpay.com',
    //     secretKey: 'moonpay_sandbox_secret_key_here',
    //     secretKeyEmbedded: 'moonpay_sandbox_secret_key_embedded_here',
    //   },
    //   production: {
    //     apiKey: 'moonpay_production_api_key_here',
    //     api: 'https://api.moonpay.com',
    //     widgetApi: 'https://buy.moonpay.com',
    //     sellWidgetApi: 'https://sell.moonpay.com',
    //     secretKey: 'moonpay_production_secret_key_here',
    //     secretKeyEmbedded: 'moonpay_production_secret_key_embedded_here',
    //     webhookSecretKey: 'moonpay_production_webhook_secret_key_here',
    //     webhookSecretKeyEmbedded: 'moonpay_production_webhook_secret_key_embedded_here',
    //   },
    //   sandboxWeb: {
    //     apiKey: 'moonpay_sandbox_web_api_key_here',
    //     api: 'https://api.moonpay.dev',
    //     widgetApi: 'https://buy-sandbox.moonpay.com',
    //     sellWidgetApi: 'https://sell-sandbox.moonpay.com',
    //     secretKey: 'moonpay_sandbox_web_secret_key_here',
    //   },
    //   productionWeb: {
    //     apiKey: 'moonpay_production_web_api_key_here',
    //     api: 'https://api.moonpay.com',
    //     widgetApi: 'https://buy.moonpay.com',
    //     sellWidgetApi: 'https://sell.moonpay.com',
    //     secretKey: 'moonpay_production_web_secret_key_here',
    //   }
    // },
    // ramp: {
    //   webhooksEnabled: false,
    //   webhookCallbackBaseUrl: 'https://bws.bitpay.com/bws/api',
    //   sandbox: {
    //     apiKey: 'ramp_sandbox_api_key_here',
    //     api: 'https://api.dev.ramp-network.org/api',
    //     widgetApi: 'https://app.dev.ramp-network.org/',
    //     signingKey: 'ramp_sandbox_signing_key_here',
    //     webhookSigningKey: 'ramp_sandbox_webhook_signing_key_here',
    //   },
    //   production: {
    //     apiKey: 'ramp_production_api_key_here',
    //     api: 'https://api.rampnetwork.com/api',
    //     widgetApi: 'https://app.rampnetwork.com/',
    //     signingKey: 'ramp_production_signing_key_here',
    //     webhookSigningKey: 'ramp_production_webhook_signing_key_here',
    //   },
    //   sandboxWeb: {
    //     apiKey: 'ramp_sandbox_web_api_key_here',
    //     api: 'https://api.dev.ramp-network.org/api',
    //     widgetApi: 'https://app.dev.ramp-network.org/',
    //     signingKey: 'ramp_sandbox_web_signing_key_here',
    //   },
    //   productionWeb: {
    //     apiKey: 'ramp_production_web_api_key_here',
    //     api: 'https://api.rampnetwork.com/api',
    //     widgetApi: 'https://app.rampnetwork.com/',
    //     signingKey: 'ramp_production_web_signing_key_here',
    //   }
    // },
    // sardine: {
    //   webhooksEnabled: false,
    //   sandbox: {
    //     api: 'https://api.sandbox.sardine.ai',
    //     secretKey: 'sardine_sandbox_secret_key_here',
    //     clientId: 'sardine_sandbox_client_id_here',
    //     webhookSecret: 'sardine_sandbox_webhook_secret_here',
    //   },
    //   production: {
    //     api: 'https://api.sardine.ai/v1',
    //     secretKey: 'sardine_production_secret_key_here',
    //     clientId: 'sardine_production_client_id_here',
    //     webhookSecret: 'sardine_production_webhook_secret_here',
    //   },
    //   sandboxWeb: {
    //     api: 'https://api.sandbox.sardine.ai',
    //     secretKey: 'sardine_sandbox_web_secret_key_here',
    //     clientId: 'sardine_sandbox_web_client_id_here',
    //   },
    //   productionWeb: {
    //     api: 'https://api.sardine.ai/v1',
    //     secretKey: 'sardine_production_web_secret_key_here',
    //     clientId: 'sardine_production_web_client_id_here',
    //   }
    // },
    // simplex: {
    //   webhooksEnabled: false,
    //   sandbox: {
    //     apiKey: 'simplex_sandbox_api_key_here',
    //     api: 'https://sandbox.test-simplexcc.com',
    //     apiSell: 'https://sell-checkout-waf.sandbox.test-simplexcc.com',
    //     appProviderId: 'simplex_provider_id_here',
    //     appSellRefId: 'simplex_sell_ref_id_here',
    //     publicKey: 'simplex_sandbox_public_key_here',
    //     publicKeyWebhook: 'simplex_sandbox_webhook_public_key_here',
    //   },
    //   production: {
    //     apiKey: 'simplex_production_api_key_here',
    //     api: 'https://backend-wallet-api.simplexcc.com',
    //     apiSell: 'https://sell-checkout-widget.simplex.com',
    //     appProviderId: 'simplex_provider_id_here',
    //     appSellRefId: 'simplex_sell_ref_id_here',
    //     publicKey: 'simplex_public_key_here',
    //     publicKeyWebhook: 'simplex_production_webhook_public_key_here',
    //   },
    //   sandboxWeb: {
    //     apiKey: 'simplex_sandbox_web_api_key_here',
    //     api: 'https://sandbox.test-simplexcc.com',
    //     apiSell: 'https://sell-checkout-waf.sandbox.test-simplexcc.com',
    //     appProviderId: 'simplex_web_provider_id_here',
    //     appSellRefId: 'simplex_web_sell_ref_id_here',
    //     publicKey: 'simplex_web_sandbox_public_key_here',
    //   },
    //   productionWeb: {
    //     apiKey: 'simplex_production_web_api_key_here',
    //     api: 'https://backend-wallet-api.simplexcc.com',
    //     apiSell: 'https://sell-checkout-widget.simplex.com',
    //     appProviderId: 'simplex_web_provider_id_here',
    //     appSellRefId: 'simplex_web_sell_ref_id_here',
    //     publicKey: 'simplex_web_public_key_here',
    //   }
    // },
    // swaps.xyz has no test network: a sandbox key still executes mainnet swaps
    // moonpaySwap: {
    //   sandbox: {
    //     api: 'https://api-v2.swaps.xyz/api',
    //     apiKey: 'moonpay_swap_sandbox_api_key_here'
    //   },
    //   production: {
    //     api: 'https://api-v2.swaps.xyz/api',
    //     apiKey: 'moonpay_swap_production_api_key_here'
    //   },
    //   // Fee BitPay takes on every swap, sent to swaps.xyz on getQuote and getAction. bps is in basis
    //   // points (100 = 1%).
    //   // receiverAddress is the EVM address paid the fee. Unset, no fee is sent and swaps.xyz
    //   // charges the fee set for the application in its console
    //   appFee: {
    //     bps: 100,
    //     receiverAddress: '0x_fee_receiver_address_here'
    //   }
    // },
    // thorswap: {
    //   sandbox: {
    //     api: 'https://dev-api.thorswap.net',
    //     apiKey: 'thorswap_sandbox_api_key_here',
    //     secretKey: 'thorswap_sandbox_secret_key_here',
    //     referer: 'thorswap_sandbox_referer_here'
    //   },
    //   production: {
    //     api: 'https://api.thorswap.net',
    //     apiKey: 'thorswap_production_api_key_here',
    //     secretKey: 'thorswap_production_secret_key_here',
    //     referer: 'thorswap_production_referer_here'
    //   },
    // },
    // transak: {
    //   webhooksEnabled: false,
    //   sandbox: {
    //     api: 'https://api-stg.transak.com',
    //     widgetApi: 'https://global-stg.transak.com',
    //     apiKey: 'transak_sandbox_api_key_here',
    //     secretKey: 'transak_sandbox_secret_key_here',
    //   },
    //   production: {
    //     api: 'https://api.transak.com',
    //     widgetApi: 'https://global.transak.com',
    //     apiKey: 'transak_production_api_key_here',
    //     secretKey: 'transak_production_secret_key_here',
    //   },
    //   sandboxWeb: {
    //     api: 'https://api-stg.transak.com',
    //     widgetApi: 'https://global-stg.transak.com',
    //     apiKey: 'transak_sandbox_web_api_key_here',
    //     secretKey: 'transak_sandbox_web_secret_key_here',
    //   },
    //   productionWeb: {
    //     api: 'https://api.transak.com',
    //     widgetApi: 'https://global.transak.com',
    //     apiKey: 'transak_production_web_api_key_here',
    //     secretKey: 'transak_production_web_secret_key_here',
    //   },
    //   whitelist: []
    // },
    // changelly: {
    //   v1: {
    //     apiKey: 'changelly_api_key',
    //     secret: 'changelly_secret',
    //     api: 'https://api.changelly.com'
    //   },
    //   v2: {
    //     secret: 'changelly_secret_v2',
    //     secret_stablecoin: 'changelly_secret_stablecoin_v2'
    //     api: 'https://api.changelly.com/v2'
    //   }
    // },
    // oneInch: {
    //   api: 'https://api.1inch.dev',
    //   apiKey: 'one_inch_api_key',
    //   referrerAddress: 'one_inch_referrer_address', // ETH
    //   referrerFee: 'one_inch_referrer_fee', // min: 0; max: 3; (represents percentage)
    // },
    // coinGecko: {
    //   api: 'https://pro-api.coingecko.com/api/',
    //   apiKey: 'coin_gecko_api_key',
    // },
    // moralis: {
    //   apiKey: 'moralis_api_key_here',
    //   whitelist: []
    // },
    // braze: {
    //   bwsTrackEventApiKey: 'braze_bws_track_event_api_key_here',
    //   bwsTrackEventApi: 'https://rest.iad-05.braze.com'
    // },
  };

  // Override default values with bws.config.js' values, if present
  const {
    BITCORE_CONFIG_PATH = path.join(__dirname, '../../../../'),
    BWS_CONFIG_PATH = path.join(__dirname, '../../')
  } = process.env;
  
  let bwsConfig;

  try {
    if (BITCORE_CONFIG_PATH) {
      if (fs.existsSync(path.join(BITCORE_CONFIG_PATH, 'bitcore.config.json'))) {
        bwsConfig = JSON.parse(fs.readFileSync(path.join(BITCORE_CONFIG_PATH, 'bitcore.config.json'), 'utf8'));
      } else if (fs.existsSync(BITCORE_CONFIG_PATH) && BITCORE_CONFIG_PATH.endsWith('.json')) {
        bwsConfig = JSON.parse(fs.readFileSync(BITCORE_CONFIG_PATH, 'utf8'));
      }
      bwsConfig = bwsConfig?.bitcoreWalletService;
      if (bwsConfig) {
        logger.info(`Using JSON config from ${BITCORE_CONFIG_PATH}`);
      }
    }

    if (!bwsConfig && BWS_CONFIG_PATH) {
      if (fs.existsSync(path.join(BWS_CONFIG_PATH, 'bws.config.js'))) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        bwsConfig = require(path.join(BWS_CONFIG_PATH, 'bws.config.js'));
      } else if (fs.existsSync(BWS_CONFIG_PATH) && BWS_CONFIG_PATH.endsWith('.js')) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        bwsConfig = require(BWS_CONFIG_PATH);
      }
      if (bwsConfig) {
        logger.info(`Using JS config from ${BWS_CONFIG_PATH}`);
      }
    }
    
    if (!bwsConfig) {
      logger.info('No config file found. Using default configuration values');
    }

    // A threshold override replaces the whole list. Lodash normally merges arrays by index.
    bwsConfig = _.mergeWith(defaultConfig, bwsConfig, (_current, value, key, target) =>
      target === defaultConfig.priceAlertsOpts && key === 'thresholds' ? value : undefined);
  } catch (err) {
    throw new Error('Error loading config file:\n' + err.stack);
  }

  if (process.env.SENDGRID_API_KEY) {
    // override the config value in bws.config.js with env var
    defaultConfig.emailOpts.sendGridApiKey = process.env.SENDGRID_API_KEY;
  }
  if (process.env.MAILERSEND_API_KEY) {
    // override the config value in bws.config.js with env var
    defaultConfig.emailOpts.mailerSendApiKey = process.env.MAILERSEND_API_KEY;
  }

  return defaultConfig;
};

export default Config();
