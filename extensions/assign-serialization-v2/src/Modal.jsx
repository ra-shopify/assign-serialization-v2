import "@shopify/ui-extensions/preact";
import { render } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { pendingSerialItem } from './Tile.jsx';

/** @typedef {{name?: string}} LineItemProperty */
/** @typedef {{uuid: string, variantId?: number, title?: string, properties?: Array<LineItemProperty> | Record<string, string> | null}} CartLineItem */
/** @typedef {{required: boolean, productTitle: string, productImage: string, variantGid: string}} MetafieldResult */
/** @typedef {{uuid: string, variantId?: number, productTitle: string, productImage: string, variantGid: string}} PendingSerialItem */
/** @typedef {{data?: string}} ScanResult */

export default async () => {
  console.log('[Modal] ===== MODAL MODULE LOADED =====');
  render(<Extension />, document.body);
};

function Extension() {
  console.log('[Modal] Extension component rendering...');
  
  const { i18n, cart, scanner, toast, navigation } = shopify;
  
  const [serialNumber, setSerialNumber] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [currentItem, setCurrentItem] = useState(/** @type {PendingSerialItem | null} */ (null));
  const [isLoading, setIsLoading] = useState(false);
  
  // Track the UUID we're currently working on to prevent re-grabbing
  const currentUuidRef = useRef(/** @type {string | null} */ (null));
  // Track if we're already searching (ref updates synchronously, unlike state)
  const isSearchingRef = useRef(false);

  // Check if a line item has the Serial No: property
  /** @param {CartLineItem} lineItem */
  const hasSerialNumberProperty = (lineItem) => {
    // Properties might be an array, object, or undefined
    const props = lineItem.properties;
    
    if (!props) {
      return false;
    }
    
    // If it's an array, use .some()
    if (Array.isArray(props)) {
      if (props.length === 0) return false;
      return props.some(
        (prop) => prop.name && (prop.name.toLowerCase() === 'serial no:' || prop.name.toLowerCase() === 'serial no')
      );
    }
    
    // If it's an object (key-value pairs), check for the key
    if (typeof props === 'object') {
      const keys = Object.keys(props);
      return keys.some(
        (key) => key.toLowerCase() === 'serial no:' || key.toLowerCase() === 'serial no'
      );
    }
    
    return false;
  };

  // Query the SerialNumberRequired metafield on a variant
  /** @param {number | undefined} variantId */
  const checkSerialNumberRequired = async (variantId) => {
    try {
      const variantGid = `gid://shopify/ProductVariant/${variantId}`;
      
      const query = `
        query getVariantMetafield($id: ID!) {
          productVariant(id: $id) {
            id
            product {
              id
              title
              featuredImage {
                url
              }
            }
            metafield(namespace: "custom", key: "SerialNumberRequired") {
              value
            }
          }
        }
      `;

      const response = await fetch('shopify:admin/api/graphql.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { id: variantGid } }),
      });

      const result = await response.json();
      
      if (result.data?.productVariant) {
        const variant = result.data.productVariant;
        return {
          required: variant.metafield?.value === 'true',
          productTitle: variant.product.title,
          productImage: variant.product.featuredImage?.url || '',
          variantGid: variant.id,
        };
      }
      return null;
    } catch (err) {
      console.error('[Modal] ERROR checking SerialNumberRequired:', err);
      return null;
    }
  };

  // Find the next item in cart that needs a serial number
  const findNextItemNeedingSerial = useCallback(async () => {
    console.log('[Modal] findNextItemNeedingSerial() called');
    
    try {
      const currentCart = cart.current.value;
      const lineItems = currentCart?.lineItems || [];
      console.log(`[Modal] Searching ${lineItems.length} line items for one needing serial`);
      
      for (const lineItem of lineItems) {
        console.log(`[Modal] Checking: "${lineItem.title}" (uuid: ${lineItem.uuid})`);
        
        // Skip items that already have Serial No: property
        if (hasSerialNumberProperty(lineItem)) {
          console.log(`[Modal] -> Already has Serial No:, skipping`);
          continue;
        }

        // Check if this item requires a serial number
        const metafieldResult = await checkSerialNumberRequired(lineItem.variantId);
        
        if (metafieldResult && metafieldResult.required) {
          console.log(`[Modal] -> Found item needing serial: uuid=${lineItem.uuid}`);
          return {
            uuid: lineItem.uuid,
            variantId: lineItem.variantId,
            productTitle: metafieldResult.productTitle,
            productImage: metafieldResult.productImage,
            variantGid: metafieldResult.variantGid,
          };
        }
      }
      
      console.log('[Modal] No items found needing serial number');
      return null;
    } catch (err) {
      console.error('[Modal] ERROR in findNextItemNeedingSerial:', err);
      return null;
    }
  }, []);

  // CHECK FOR PENDING ITEM ON EVERY RENDER
  // This is the key fix - if there's a pending item from the Tile, use it immediately
  if (pendingSerialItem.value && pendingSerialItem.value.uuid !== currentUuidRef.current) {
    const pending = /** @type {PendingSerialItem} */ (pendingSerialItem.value);
    console.log(`[Modal] *** FOUND PENDING ITEM: uuid=${pending.uuid} ***`);
    
    // Clear the signal immediately so we don't grab it again
    pendingSerialItem.value = null;
    
    // Update our tracking refs
    currentUuidRef.current = pending.uuid;
    isSearchingRef.current = false; // Reset search flag since we have an item
    
    // Set the current item (this will trigger a re-render)
    if (!currentItem || currentItem.uuid !== pending.uuid) {
      console.log(`[Modal] Setting currentItem to pending item with uuid=${pending.uuid}`);
      setCurrentItem(pending);
      setSerialNumber('');
      setError(null);
      setIsLoading(false);
    }
  }

  // Handle scanner data
  const handleScannerData = useCallback(async (/** @type {ScanResult} */ scanResult) => {
    console.log('[Modal] Scanner data received:', scanResult);
    if (scanResult?.data && currentItem) {
      setSerialNumber(scanResult.data);
      // Auto-submit after successful scan
      await handleSubmitSerialNumber(scanResult.data);
    }
  }, [currentItem]);

  // Register scanner listener
  useEffect(() => {
    if (scanner?.scannerData?.current?.subscribe) {
      const unsubscribe = scanner.scannerData.current.subscribe((/** @type {ScanResult} */ scanResult) => {
        if (scanResult?.data) {
          handleScannerData(scanResult);
        }
      });
      return () => { if (unsubscribe) unsubscribe(); };
    }
  }, [scanner, handleScannerData]);

  // Handle serial number submission
  /** @param {string=} serialToSubmit */
  const handleSubmitSerialNumber = async (serialToSubmit) => {
    const serialValue = serialToSubmit || serialNumber;
    
    if (!serialValue.trim()) {
      setError('Please enter a serial number');
      return;
    }

    if (!currentItem) {
      setError('No item selected');
      return;
    }

    console.log(`[Modal] *** SUBMITTING SERIAL FOR UUID: ${currentItem.uuid} ***`);
    console.log(`[Modal] Serial value: "${serialValue.trim()}"`);
    
    setIsSubmitting(true);
    setError(null);

    try {
      // Add the Serial No: property to the line item using UUID
      console.log(`[Modal] Calling cart.addLineItemProperties("${currentItem.uuid}", {'Serial No:': '${serialValue.trim()}'})`);
      await cart.addLineItemProperties(currentItem.uuid, {
        'Serial No:': serialValue.trim(),
      });
      console.log(`[Modal] *** SUCCESS: Serial added to uuid=${currentItem.uuid} ***`);

      // Show success toast
      if (toast) {
        toast.show('Serial number added successfully');
      }

      // Clear current item and tracking
      currentUuidRef.current = null;
      isSearchingRef.current = false;
      setSerialNumber('');
      setCurrentItem(null);

      // Dismiss the modal after successful submission
      console.log('[Modal] Serial added successfully, dismissing modal');
      window.close();
    } catch (err) {
      console.error('[Modal] ERROR adding serial number:', err);
      setError('Failed to add serial number. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // If no current item and nothing pending, try to find one
  useEffect(() => {
    // Use ref to prevent multiple concurrent searches (ref updates synchronously)
    if (!currentItem && !pendingSerialItem.value && !isSearchingRef.current) {
      console.log('[Modal] No current item, searching for items needing serial...');
      isSearchingRef.current = true; // Set IMMEDIATELY (synchronous)
      setIsLoading(true);
      
      findNextItemNeedingSerial().then((item) => {
        if (item) {
          console.log(`[Modal] Found item via search: uuid=${item.uuid}`);
          currentUuidRef.current = item.uuid;
          setCurrentItem(item);
        }
        setIsLoading(false);
        isSearchingRef.current = false;
      }).catch((err) => {
        console.error('[Modal] Error in search:', err);
        setIsLoading(false);
        isSearchingRef.current = false;
      });
    }
  }, [currentItem, findNextItemNeedingSerial]);

  // Loading state
  if (isLoading) {
    return (
      <s-page heading={i18n.translate('modal_heading')}>
        <s-scroll-box>
          <s-box padding="base">
            <s-text>Loading...</s-text>
          </s-box>
        </s-scroll-box>
      </s-page>
    );
  }

  // If no item needs serial number
  if (!currentItem) {
    return (
      <s-page heading={i18n.translate('modal_heading')}>
        <s-scroll-box>
          <s-box padding="base">
            <s-stack direction="block" gap="base">
              <s-text>{i18n.translate('all_processed')}</s-text>
            </s-stack>
          </s-box>
        </s-scroll-box>
      </s-page>
    );
  }

  console.log(`[Modal] Rendering form for: "${currentItem.productTitle}" (uuid: ${currentItem.uuid})`);
  
  return (
    <s-page heading={i18n.translate('modal_heading')}>
      <s-scroll-box>
        <s-box padding="base">
          <s-stack direction="block" gap="small">
            {/* Product Info - centered */}
            <s-stack direction="block" gap="small" alignItems="center">
              <s-text type="strong">{currentItem.productTitle}</s-text>
              {currentItem.productImage && (
                <s-box inlineSize="144px" blockSize="144px">
                  <s-image
                    src={currentItem.productImage}
                    alt={currentItem.productTitle}
                    objectFit="contain"
                  />
                </s-box>
              )}
            </s-stack>

            {/* Error Banner */}
            {error && (
              <s-banner tone="critical" heading="Error">
                <s-text>{error}</s-text>
              </s-banner>
            )}

            {/* Serial Number Input - full width */}
            <s-text-field
              label={i18n.translate('enter_serial')}
              value={serialNumber}
              onInput={(e) => {
                const nextValue = /** @type {{ value?: string } | null} */ (e.target)?.value ?? '';
                setSerialNumber(nextValue);
              }}
              placeholder={i18n.translate('enter_serial')}
              disabled={isSubmitting}
            />

            {/* Submit Button - full width */}
            <s-button
              variant="primary"
              onClick={() => handleSubmitSerialNumber()}
              disabled={!serialNumber.trim() || isSubmitting}
            >
              {isSubmitting ? 'Adding...' : i18n.translate('add_serial')}
            </s-button>
          </s-stack>
        </s-box>
      </s-scroll-box>
    </s-page>
  );
}
