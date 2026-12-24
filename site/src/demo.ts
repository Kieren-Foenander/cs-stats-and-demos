/** Where Valve keeps demos. Nothing else is ever fetched for a visitor, whatever Steam answers. */
const DEMO = /^https?:\/\/(replay\d{1,4}\.valve\.net\/730\/\d{1,24}_\d{1,12}\.dem\.bz2)$/

/** The address to fetch a demo at, if it is one of Valve's. Their servers only speak plain HTTP. */
export const demoAddress = (address: string) => {
  const place = DEMO.exec(address)?.[1]

  return place === undefined ? undefined : `http://${place}`
}

/** The address again, but on the server that plays Valve's while trying things. */
export const standIn = (address: string, server: string) => (server === "" ? address : new URL(new URL(address).pathname, server).href)
