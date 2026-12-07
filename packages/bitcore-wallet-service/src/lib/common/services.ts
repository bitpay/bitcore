'use strict';

export const Services = {
  // Recommended whitelist of contracts as spenders for ERC20 tokens.
  // An entry vouches for its address on its chain only (a key of Constants.EVM_CHAINS):
  // the same address on another chain can be a different contract. A contract deployed at
  // the same address on several chains takes one entry per chain
  ERC20_SPENDER_APPROVAL_WHITELIST: [
    {
      address: '0x11111112542D85B3EF69AE05771c2dCCff4fAa26', // 1inch v3 Contract address
      chain: 'eth',
      contractName: '1inch V3',
      name: '1inch',
      url: 'https://app.1inch.io'
    },
    {
      address: '0x1111111254fb6c44bac0bed2854e76f90643097d', // 1inch v4 Contract address
      chain: 'eth',
      contractName: '1inch V4',
      name: '1inch',
      url: 'https://app.1inch.io'
    },
    {
      address: '0xE592427A0AEce92De3Edee1F18E0157C05861564', // Uniswap V3: Router Contract address
      chain: 'eth',
      contractName: 'Uniswap V3: Router',
      name: 'Uniswap',
      url: 'https://app.uniswap.org'
    },
    {
      address: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', // Uniswap V2: Router 2 Contract address
      chain: 'eth',
      contractName: 'Uniswap V2: Router 2',
      name: 'Uniswap',
      url: 'https://app.uniswap.org'
    },
    {
      address: '0xd9e1ce17f2641f24ae83637ab66a2cca9c378b9f', // SushiSwap: Router Contract address
      chain: 'eth',
      contractName: 'SushiSwap: Router',
      name: 'SushiSwap',
      url: 'https://www.sushi.com/swap'
    },
    {
      address: '0xD37BbE5744D730a1d98d8DC97c42F0Ca46aD7146', // THORChain: THORChain Router v4.1.1 Contract address
      chain: 'eth',
      contractName: 'THORChain: THORChain Router v4.1.1',
      name: 'THORChain',
      url: 'https://thorchain.org/'
    },
    // swaps.xyz routers that MoonPay swaps approve tokens to, on the EVM chains the
    // app offers. List: https://docs.swaps.xyz/resources/contract-addresses
    // swaps.xyz says the router used can change between requests and new versions
    // can be deployed, so re-check that page when a MoonPay approval shows as unverified
    {
      address: '0x1b6257CAE4192e62B629eFCa21771be3D759183D', // swaps.xyz router on Ethereum
      chain: 'eth',
      contractName: 'swaps.xyz Router (Ethereum)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0xa6f6e791C0152fb983162A216BFa9229e30896C6', // swaps.xyz router on Ethereum
      chain: 'eth',
      contractName: 'swaps.xyz Router (Ethereum)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0x38630c8ec92494CF96ded12060d8136B75e7a8b5', // swaps.xyz router on Polygon
      chain: 'matic',
      contractName: 'swaps.xyz Router (Polygon)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0x186693930246ADe77266BA9192Ff91f3E7eD86a7', // swaps.xyz router on Polygon
      chain: 'matic',
      contractName: 'swaps.xyz Router (Polygon)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0x5813877Cdda5F0f56EeaB9326A42804A09e2CD8c', // swaps.xyz router on Arbitrum
      chain: 'arb',
      contractName: 'swaps.xyz Router (Arbitrum)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0x8Caab918EF27Ee30dC8f37cC0fc62cd8c5B07977', // swaps.xyz router on Arbitrum
      chain: 'arb',
      contractName: 'swaps.xyz Router (Arbitrum)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0x0929222bC7Cc533aecC1ccFe9d9Bd6ecbB0CBF43', // swaps.xyz router on Base
      chain: 'base',
      contractName: 'swaps.xyz Router (Base)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0x6A75890a41CEb02CDB99942E6a555Eb81eA961Aa', // swaps.xyz router on Base
      chain: 'base',
      contractName: 'swaps.xyz Router (Base)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    },
    {
      address: '0xA9A62213787F6e609065f20c369dBFDFD6e32bE0', // swaps.xyz router on Optimism
      chain: 'op',
      contractName: 'swaps.xyz Router (Optimism)',
      name: 'MoonPay',
      url: 'https://www.moonpay.com'
    }
  ]
} as const;
