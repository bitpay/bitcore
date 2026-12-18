module.exports = {
  basePath: '/bws/api',
  disableLogs: false,
  port: 3232,
  allowRegtest: false,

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
      testnet: {
        url: 'https://api.bitcore.io',
        regtestEnabled: false
      },
      testnet3: {
        url: 'https://api.bitcore.io'
      },
      signet: {
        url: 'https://api.bitcore.io'
      },
    },
    bch: {
      livenet: {
        url: 'https://api.bitcore.io'
      },
      testnet: {
        url: 'https://api.bitcore.io',
        regtestEnabled: false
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
      },
    },
    eth: {
      livenet: {
        url: 'https://api-eth.bitcore.io'
      },
      testnet: {
        url: 'https://api-eth.bitcore.io',
        regtestEnabled: false
      },
      sepolia: {
        url: 'https://api-eth.bitcore.io'
      },
      holesky: {
        url: 'https://api-eth.bitcore.io'
      },
    },
    xrp: {
      livenet: {
        url: 'https://api-xrp.bitcore.io'
      },
      testnet: {
        url: 'https://api-xrp.bitcore.io',
        regtestEnabled: false
      }
    },
    doge: {
      livenet: {
        url: 'https://api.bitcore.io'
      },
      testnet: {
        url: 'https://api.bitcore.io',
        regtestEnabled: false
      }
    },
    ltc: {
      livenet: {
        url: 'https://api.bitcore.io'
      },
      testnet: {
        url: 'https://api.bitcore.io',
        regtestEnabled: false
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
    authorizationKey: 'You_have_to_put_something_here'
  },
  // Price alerts run by default. Set workerEnabled to false for API-only operation.
  priceAlertsOpts: {
    enabled: true,
    workerEnabled: true,
    pollIntervalMs: 60000,
    maxSourceAgeMs: 300000,
    coinGeckoBatchSize: 100, // maximum 515
    brazeTimeoutMs: 10000,
    brazeConcurrency: 4, // simultaneous push requests per worker
    brazeBatchSize: 50, // matching profile/device pairs per push request (1-50)
    brazeBatchWaitMs: 1000, // maximum time to collect a partial batch before queueing it
    brazeFailureThreshold: 5, // consecutive failed push requests before pausing
    brazeRecoveryDelayMs: 60000, // minimum wait before trying one eligible alert
    maxReservationsPerMarket: 48, // successful reservations per market/currency turn
    maxCandidatesPerMarket: 100, // all rules evaluated per turn, including paused subscriptions
    maxOutstandingDeliveries: 200, // buffered, queued and in-flight recipients across all markets
    maxEnabledRules: 20,
    // thresholds: [5, 10, 15, 20], // Optional override. Defaults also include 0.1 during internal testing.
    campaignId: '',
    appleMessageVariationId: '',
    androidMessageVariationId: ''
  },
  fiatRateServiceOpts: {
    defaultProvider: 'BitPay',
    fetchInterval: 5 // in minutes
  },
  maintenanceOpts: {
    maintenanceMode: false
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
        removed: false,
        // config: {
        //   embeddedBuyDisabled: false // true: no in-app MoonPay checkout, the app goes to the MoonPay widget
        // }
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
        removed: false,
        // config: {
        //   headlessBuyDisabled: false, // true: no in-app Transak checkout, the app goes to the Transak widget
        //   headlessKycDisabled: false // true: no in-app KYC, the app goes to the Transak widget
        // }
      },
      wyre: {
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
  //     widgetApi: 'https://api-gateway-stg.transak.com',
  //     apiKey: 'transak_sandbox_api_key_here',
  //     apiKeyHeadless: 'transak_sandbox_headless_api_key_here',
  //     secretKey: 'transak_sandbox_secret_key_here',
  //   },
  //   production: {
  //     api: 'https://api.transak.com',
  //     widgetApi: 'https://api-gateway.transak.com',
  //     apiKey: 'transak_production_api_key_here',
  //     apiKeyHeadless: 'transak_production_headless_api_key_here',
  //     secretKey: 'transak_production_secret_key_here',
  //   },
  //   sandboxWeb: {
  //     api: 'https://api-stg.transak.com',
  //     widgetApi: 'https://api-gateway-stg.transak.com',
  //     apiKey: 'transak_sandbox_web_api_key_here',
  //     secretKey: 'transak_sandbox_web_secret_key_here',
  //   },
  //   productionWeb: {
  //     api: 'https://api.transak.com',
  //     widgetApi: 'https://api-gateway.transak.com',
  //     apiKey: 'transak_production_web_api_key_here',
  //     secretKey: 'transak_production_web_secret_key_here',
  //   },
  //   whitelist: []
  // },
  // wyre: {
  //   sandbox: {
  //     apiKey: 'wyre_sandbox_api_key_here',
  //     secretApiKey: 'wyre_sandbox_secret_api_key_here',
  //     api: 'https://api.testwyre.com',
  //     widgetUrl: 'https://pay.testwyre.com',
  //     appProviderAccountId: 'wyre_provider_sandbox_account_id_here'
  //   },
  //   production: {
  //     apiKey: 'wyre_production_api_key_here',
  //     secretApiKey: 'wyre_production_secret_api_key_here',
  //     api: 'https://api.sendwyre.com',
  //     widgetUrl: 'https://pay.sendwyre.com/',
  //     appProviderAccountId: 'wyre_provider_production_account_id_here'
  //   }
  // },
  // changelly: {
  //   v1: {
  //     apiKey: 'changelly_api_key',
  //     secret: 'changelly_secret',
  //     api: 'https://api.changelly.com'
  //   },
  //   v2: {
  //     secret: 'changelly_secret_v2',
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
  //   api: 'https://api.coingecko.com/api',
  // },
  // moralis: {
  //   apiKey: 'moralis_api_key_here',
  //   whitelist: []
  // },
  // braze: {
  //   bwsTrackEventApiKey: 'braze_bws_track_event_api_key_here',
  //   bwsTrackEventApi: 'https://rest.iad-05.braze.com'
  // },
  // To use email notifications uncomment this:
  // emailOpts: {
  //  host: 'localhost',
  //  port: 25,
  //  ignoreTLS: true,
  //  subjectPrefix: '[Wallet Service]',
  //  from: 'wallet-service@bitcore.io',
  //  // Note: Prod templates are in a the copay-emails repo (https://github.com/bitpay/copay-emails)
  //  templatePath: 'templates',
  //  defaultLanguage: 'en',
  //  defaultUnit: 'btc',
  //  publicTxUrlTemplate: {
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
  //  },
  //   ltc: {
  //     livenet: 'https://bitpay.com/insight/#/LTC/mainnet/tx/{{txid}}',
  //     testnet: 'https://bitpay.com/insight/#/LTC/testnet/tx/{{txid}}',
  //  }
  // },
  // },
  // To use sendgrid:
  // const sgMail = require('@sendgrid/mail');
  // sgMail.setApiKey(process.env.SENDGRID_API_KEY);
  //
  //
  // //then add:
  // mailer: sgMail,
};
