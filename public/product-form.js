// Shared by the add and edit product pages: grocery fields, sale price and a preview of the customer's card.
const ProductForm = (() => {
  const AISLES = ['Produce', 'Dairy & eggs', 'Bakery', 'Meat & seafood', 'Pantry', 'Frozen', 'Drinks', 'Snacks', 'Other'];
  const MIN_DAYS = 3;

  const groceryFields = `
    <fieldset class="grocery-fields" hidden>
      <legend>Grocery details</legend>
      <label>Brand* <input type="text" name="brand" maxlength="100"></label>
      <label>Size or weight <input type="text" name="size" maxlength="60" placeholder="16 oz"></label>
      <label>Aisle <select name="grocery_type">${AISLES.map(a => `<option>${a}</option>`).join('')}</select></label>
      <label>Expiry date* <input type="date" name="expiry_date"></label>
      <p class="hint">Must be at least ${MIN_DAYS} days away. We stop selling the item once it gets closer than that. Customers pick groceries up within 24 hours of ordering.</p>
    </fieldset>`;

  function dateInDays(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function attach(form, imageUrl) {
    const { elements } = form;
    const row = name => elements[name].closest('.row-2, .row') || elements[name].closest('label');
    row('category').insertAdjacentHTML('afterend', groceryFields);
    row('discount').insertAdjacentHTML('afterend',
      '<label class="sale-price">Sale price (USD) <input type="number" name="sale_price" step="0.01" min="0.01"></label>');
    const grocery = form.querySelector('.grocery-fields');
    const pickup = row('pickup_start_time');
    const preview = form.querySelector('[data-listing-preview]');
    preview.innerHTML = '<h2 class="preview-title">What customers will see</h2><div class="listing-preview"></div>';
    elements.expiry_date.min = dateInDays(MIN_DAYS);

    const number = name => Number(elements[name].value) || 0;
    const local = name => (elements[name].value ? new Date(elements[name].value) : null);

    function showSalePrice() {
      elements.sale_price.value = number('price') > 0 ? (number('price') * (1 - number('discount') / 100)).toFixed(2) : '';
    }

    function refresh() {
      const isGrocery = elements.category.value === 'grocery';
      grocery.hidden = !isGrocery;
      pickup.hidden = isGrocery;
      elements.brand.required = elements.expiry_date.required = isGrocery;
      const price = number('price');
      const discount = Math.min(number('discount'), 95);
      preview.querySelector('.listing-preview').innerHTML = GR.productCard({
        type: 'product', id: 0, vendorId: 0, vendorName: 'Your store',
        name: elements.name.value || 'Product name', description: elements.description.value,
        image: imageUrl(), isPremium: ['true', '1'].includes(elements.is_premium.value),
        brand: isGrocery ? elements.brand.value : '', size: isGrocery ? elements.size.value : '',
        freshUntil: isGrocery ? elements.expiry_date.value : null,
        originalPrice: price, price: price * (1 - discount / 100), savePercent: Math.round(discount),
        quantity: number('quantity'),
        pickupStart: isGrocery ? null : local('pickup_start_time'), pickupEnd: isGrocery ? null : local('pickup_end_time')
      });
      // The preview is a picture of the card, so nothing in it can be pressed or focused.
      preview.querySelector('.listing-preview').inert = true;
    }

    form.addEventListener('input', event => {
      if (event.target.name === 'sale_price') {
        const sale = number('sale_price');
        if (number('price') > 0 && sale > 0 && sale <= number('price')) {
          elements.discount.value = ((1 - sale / number('price')) * 100).toFixed(2);
        }
      } else if (['price', 'discount'].includes(event.target.name)) showSalePrice();
      refresh();
    });
    form.addEventListener('change', refresh);

    function fill(product) {
      elements.brand.value = product.brand || '';
      elements.size.value = product.size || '';
      elements.grocery_type.value = AISLES.includes(product.grocery_type) ? product.grocery_type : 'Other';
      elements.expiry_date.value = product.expiry_date ? product.expiry_date.slice(0, 10) : '';
      showSalePrice();
      refresh();
    }

    refresh();
    return { refresh, fill };
  }

  return { attach };
})();
